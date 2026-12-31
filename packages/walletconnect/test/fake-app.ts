import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, randomBytes } from '@noble/hashes/utils.js';

import { type Channel, channelOf, open, seal } from '../src/channel.ts';
import { openRelay, type Relay } from '../src/relay.ts';

type Fields = Record<string, unknown>;
export type Reply = { result: unknown } | { error: { code: number; message: string } };

interface Namespace {
  readonly chains?: readonly string[];
  readonly methods?: readonly string[];
  readonly events?: readonly string[];
}

export interface AppOptions {
  readonly WebSocket: typeof WebSocket;
  readonly address?: string;
  readonly name?: string;
  readonly url?: string;
  readonly required?: Readonly<Record<string, Namespace>>;
  readonly optional?: Readonly<Record<string, Namespace>>;
  /** How long its question is good for, in milliseconds. Its link is always good for five minutes. */
  readonly patience?: number;
  readonly now?: () => number;
}

const LINK_LIFETIME = 5 * 60_000;

/** What most apps ask for. */
export const USUAL: Readonly<Record<string, Namespace>> = {
  eip155: {
    chains: ['eip155:1', 'eip155:10', 'eip155:8453', 'eip155:43114'],
    methods: ['eth_sendTransaction', 'personal_sign', 'eth_signTypedData_v4', 'eth_sign'],
    events: ['accountsChanged', 'chainChanged', 'message', 'disconnect', 'connect'],
  },
};

/**
 * The other side: an app that somebody wants to connect with their wallet. Written from the same specification, and
 * compared by hand with WalletConnect's own code for apps.
 */
export async function openApp(options: AppOptions) {
  const {
    WebSocket,
    address = 'wss://relay.example',
    name = 'Swap',
    url = 'https://swap.example',
    required,
    optional = USUAL,
    patience = LINK_LIFETIME,
    now = Date.now,
  } = options;
  const pairing = channelOf(bytesToHex(randomBytes(32)));
  const secret = x25519.utils.randomSecretKey();
  const publicKey = bytesToHex(x25519.getPublicKey(secret));

  let lastId = now() * 1000;
  const answers = new Map<number, (reply: Reply) => void>();
  /** Everything that the wallet has said without being asked, the oldest first. */
  const told: { method: string; params: Fields }[] = [];
  let session: Channel | undefined;
  /** What the user has allowed, as the wallet has said it last. */
  let allowed: Fields | undefined;
  /** What the app says to a message of the wallet. */
  let react: (method: string) => Reply = () => ({ result: true });

  const relay: Relay = await openRelay({
    address,
    WebSocket,
    projectId: 'an-app',
    seed: bytesToHex(randomBytes(32)),
    onMessage: receive,
    onEnd: () => undefined,
  });

  const publish = (channel: Channel, content: object, tag: number) =>
    relay.publish({
      topic: channel.topic,
      message: seal(channel, { jsonrpc: '2.0', ...content }),
      tag,
      ttl: 300,
    });

  async function receive({ topic, message }: { topic: string; message: string }): Promise<void> {
    const channel = topic === pairing.topic ? pairing : session;
    const content = channel && open(channel, message);
    if (!channel || !content) return;
    const { id, method, params } = content as { id: number; method?: string; params: Fields };
    if (method === undefined) {
      const reply = content as Reply;
      if (channel === pairing && 'result' in reply) await meet(reply.result as Fields);
      answers.get(id)?.('result' in reply ? { result: reply.result } : { error: reply.error });
      answers.delete(id);
      return;
    }
    told.push({ method, params });
    if (method === 'wc_sessionSettle') allowed = params;
    if (method === 'wc_sessionUpdate') allowed = { ...allowed, ...params };
    if (method === 'wc_sessionDelete') allowed = undefined;
    void publish(channel, { id, ...react(method) }, 1103);
  }

  /** The user has said yes, so both sides know the key of the new line. */
  async function meet({ responderPublicKey }: Fields): Promise<void> {
    const shared = x25519.getSharedSecret(secret, hexToBytes(String(responderPublicKey)));
    session = channelOf(bytesToHex(hkdf(sha256, shared, undefined, undefined, 32)));
    await relay.subscribe([session.topic]);
  }

  function ask(channel: Channel, method: string, params: object, id = ++lastId): Promise<Reply> {
    return new Promise((resolve) => {
      answers.set(id, resolve);
      void publish(channel, { id, method, params }, 1100);
    });
  }

  await relay.subscribe([pairing.topic]);
  const inSeconds = (time: number) => Math.floor((now() + time) / 1000);
  const expiryTimestamp = inSeconds(LINK_LIFETIME);
  /** What came of the wish to connect. */
  const connected = ask(pairing, 'wc_sessionPropose', {
    relays: [{ protocol: 'irn' }],
    proposer: {
      publicKey,
      metadata: { name, url, description: 'An app', icons: [`${url}/a.png`] },
    },
    requiredNamespaces: required ?? {},
    optionalNamespaces: optional,
    expiryTimestamp: inSeconds(patience),
  });

  const requireSession = (): Channel => {
    if (!session) throw new Error('This app is not connected.');
    return session;
  };

  return {
    /** What the app shows to the user. */
    link: `wc:${pairing.topic}@2?relay-protocol=irn&symKey=${pairing.key}&expiryTimestamp=${String(expiryTimestamp)}`,
    connected,
    told,
    pairing,
    relay,
    get session() {
      return session;
    },
    get allowed() {
      return allowed as
        { namespaces: Record<string, Record<string, string[]>>; expiry: number } | undefined;
    },
    onTold(next: typeof react) {
      react = next;
    },
    /** Asks the wallet something, as a website would. */
    request: (
      method: string,
      params: unknown,
      { chain = 'eip155:1', id, expiry }: { chain?: string; id?: number; expiry?: number } = {},
    ) => {
      const request = {
        method,
        params,
        ...(expiry === undefined ? {} : { expiryTimestamp: expiry }),
      };
      return ask(requireSession(), 'wc_sessionRequest', { request, chainId: chain }, id);
    },
    /** Sends anything on the line to the wallet. */
    say: (method: string, params: object = {}) => ask(requireSession(), method, params),
    /** Sends anything on the line where it has asked to connect. */
    sayFirst: (method: string, params: object = {}) => ask(pairing, method, params),
    leave: () => ask(requireSession(), 'wc_sessionDelete', { code: 6000, message: 'Bye' }),
  };
}

export type App = Awaited<ReturnType<typeof openApp>>;

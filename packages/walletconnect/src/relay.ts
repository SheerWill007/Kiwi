import { isKey } from './channel.ts';
import { asObject, parseObject } from './encoding.ts';
import { WalletConnectError } from './errors.ts';
import { proveName } from './relay-name.ts';

/** A message for an app, already in its envelope. */
export interface Outgoing {
  readonly topic: string;
  readonly message: string;
  /** Which kind of message it is, as a number of the protocol. The relay gets to know that much. */
  readonly tag: number;
  /** How long the relay keeps it for an app that is away, in seconds. */
  readonly ttl: number;
}

/** A message from an app, still in its envelope. */
export interface Arrived {
  readonly topic: string;
  readonly message: string;
  /** What WalletConnect's own server says about where it comes from. `readHint` reads it. */
  readonly attestation: string | undefined;
}

export interface Relay {
  /** Listens to more topics. What was kept for this wallet arrives right after that. */
  subscribe(topics: readonly string[]): Promise<void>;
  unsubscribe(topic: string): Promise<void>;
  /** Done when the relay has it, not when the app has it. */
  publish(message: Outgoing): Promise<void>;
  close(): void;
}

export interface RelayOptions {
  /** Where the relay is, beginning with `wss://`. */
  readonly address: string;
  /** Who runs this wallet, for the people who run the relay. It is public. */
  readonly projectId: string;
  /** Makes the name of this wallet. The relay keeps messages for that name. */
  readonly seed: string;
  /**
   * Gets one message after the other. The relay hears that it has arrived when this is done, and sends it again to the
   * next connection if that never happens.
   */
  readonly onMessage: (arrived: Arrived) => Promise<void>;
  /** The connection is gone, and nobody has closed it here. */
  readonly onEnd: () => void;
  readonly now?: () => number;
  /** Tests put their own here. */
  readonly WebSocket?: typeof WebSocket;
}

/** Longer than anybody waits for something that works. */
const PATIENCE = 10_000;
/** Chrome stops a service worker after 30 seconds without a message, and the connection with it. */
const KEEP_ALIVE = 20_000;
/** Far more than any question that a person could read. */
const MAX_MESSAGE = 1_000_000;
/** No question has this number. */
const OPENING = 0;

interface Question {
  readonly resolve: (result: unknown) => void;
  readonly reject: (error: Error) => void;
}

const noAnswer = () =>
  new WalletConnectError('app-relay', 'WalletConnect’s server does not answer. Please try again.');

/** Connects to the relay, which passes on messages between apps and wallets and cannot read them. */
export async function openRelay({
  address,
  projectId,
  seed,
  onMessage,
  onEnd,
  now = Date.now,
  WebSocket = globalThis.WebSocket,
}: RelayOptions): Promise<Relay> {
  // A browser cannot send headers with this, so the proof has to be in the address. It is good for this relay only.
  const parts = new URLSearchParams({
    auth: proveName(seed, address, now()),
    projectId,
    ua: 'wc-2/kiwi-0.1.0',
  });
  const socket = new WebSocket(`${address}/?${parts.toString()}`);
  const questions = new Map<number, Question>();
  /** What the relay calls each subscription, by topic. */
  const subscriptions = new Map<string, string>();
  let lastId = 0;
  let isOpen = false;
  let isOver = false;
  let last = Promise.resolve();

  const timer = setInterval(() => {
    const [topic] = subscriptions.keys();
    if (topic === undefined) return;
    // Asking for the same topic again changes nothing. If no answer comes, the connection is dead without saying so.
    ask('irn_subscribe', { topic }).catch(() => {
      end();
      socket.close();
    });
  }, KEEP_ALIVE);

  function end(isWanted = false): void {
    if (isOver) return;
    isOver = true;
    clearInterval(timer);
    for (const { reject } of questions.values()) reject(noAnswer());
    questions.clear();
    if (isOpen && !isWanted) onEnd();
  }

  const say = (message: object) => {
    if (!isOver && socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  };

  async function ask(method: string, params: object): Promise<unknown> {
    // The time and three more digits, like all numbers in this protocol. Never the same one twice.
    lastId = Math.max(lastId + 1, now() * 1000);
    const id = lastId;
    let patience: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise((resolve, reject) => {
        if (isOver) {
          reject(noAnswer());
          return;
        }
        questions.set(id, { resolve, reject });
        patience = setTimeout(() => {
          reject(noAnswer());
        }, PATIENCE);
        say({ id, jsonrpc: '2.0', method, params });
      });
    } finally {
      clearTimeout(patience);
      questions.delete(id);
    }
  }

  /** Takes a message from an app. It counts as arrived only when nothing can get lost any more. */
  function take(id: unknown, params: unknown): void {
    const { topic, message, attestation } = asObject(asObject(params)?.['data']) ?? {};
    if (typeof topic !== 'string' || typeof message !== 'string') return;
    const arrived = {
      topic,
      message,
      attestation: typeof attestation === 'string' ? attestation : undefined,
    };
    last = last
      .then(() => (isOver ? undefined : onMessage(arrived)))
      .then(
        () => {
          say({ id, jsonrpc: '2.0', result: true });
        },
        () => undefined,
      );
  }

  socket.onmessage = ({ data }: { readonly data: unknown }) => {
    if (isOver || typeof data !== 'string' || data.length > MAX_MESSAGE) return;
    const { id, method, params, result, error } = parseObject(data) ?? {};
    if (method === 'irn_subscription') {
      take(id, params);
    } else if (typeof id === 'number') {
      const question = questions.get(id);
      if (error === undefined) question?.resolve(result);
      else question?.reject(noAnswer());
    }
  };
  const lost = () => {
    end();
  };
  socket.onclose = lost;
  socket.onerror = lost;

  // Opening is like a question: it fails if the connection ends before that. The browser does not say why it did. It
  // could be the network, or the relay does not accept the project ID.
  await new Promise((resolve, reject) => {
    questions.set(OPENING, { resolve, reject });
    const patience = setTimeout(() => {
      end();
      socket.close();
    }, PATIENCE);
    socket.onopen = () => {
      clearTimeout(patience);
      questions.delete(OPENING);
      isOpen = !isOver;
      resolve(undefined);
    };
  });

  return {
    async subscribe(topics) {
      const names = await ask('irn_batchSubscribe', { topics });
      if (!Array.isArray(names) || names.length !== topics.length || !names.every(isKey)) {
        throw noAnswer();
      }
      topics.forEach((topic, at) => subscriptions.set(topic, String(names[at])));
    },
    async unsubscribe(topic) {
      const id = subscriptions.get(topic);
      if (id === undefined) return;
      subscriptions.delete(topic);
      await ask('irn_unsubscribe', { topic, id });
    },
    async publish({ topic, message, tag, ttl }) {
      if ((await ask('irn_publish', { topic, message, tag, ttl })) !== true) throw noAnswer();
    },
    close() {
      end(true);
      socket.close();
    },
  };
}

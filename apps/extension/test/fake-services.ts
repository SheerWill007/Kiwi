import { type Purpose, signInText } from '@kiwi-wallet/blockchain-sdk';
import type { ApiSchemas } from '@kiwi-wallet/shared-types';
import { getAddress, type Hex, recoverMessageAddress } from 'viem';

interface User {
  readonly address: string;
  readonly purpose: Purpose;
}

const DAY = 86_400_000;
const at = (time: number) => `${new Date(time).toISOString().slice(0, 19)}Z`;
const code = (length: number) =>
  Array.from({ length }, () => Math.floor(Math.random() * 16).toString(16)).join('');

/**
 * Just enough of the optional server, in memory. Like the real one, it hands out codes that work once, checks every
 * signature, and never gets an address that nobody has signed in with.
 */
export function fakeServices(now: () => number, address = 'https://kiwi.example/') {
  const codes = new Map<string, ApiSchemas['Challenge']>();
  const sessions = new Map<string, User>();
  const metadata = new Map<string, ApiSchemas['Metadata']>();
  /** What each device is connected with, encrypted. By the address of the wallet, and then by device. */
  const lists = new Map<string, Map<string, ApiSchemas['DeviceList']>>();
  const notifications = new Map<string, ApiSchemas['Notifications']>();
  /** Everything that was asked, as "GET networks". */
  const asked: string[] = [];
  /** Every text that left the wallet for this server. */
  const received: string[] = [];
  const followed: string[] = [];
  const shown: {
    networks: number[];
    prices: ApiSchemas['Price'][];
    transfers: ApiSchemas['Transfer'][];
    approvals: ApiSchemas['Approval'][];
    tokens: ApiSchemas['FoundToken'][];
    holdings: ApiSchemas['Holding'][];
    next: string | null;
    /** The pages of the gallery by their names. The first one has none. Without any, nobody looks for NFTs here. */
    nfts: Record<string, ApiSchemas['NftPage']> | undefined;
    /** Pictures by "contract id". */
    pictures: Map<string, Uint8Array<ArrayBuffer>>;
  } = {
    networks: [1, 137],
    prices: [],
    transfers: [],
    approvals: [],
    tokens: [],
    next: null,
    holdings: [],
    nfts: undefined,
    pictures: new Map(),
  };
  /** Runs before each answer. It can wait, change something, or throw as if nobody answered. */
  const before: { answer?: (question: string) => unknown } = {};

  const since = at(now() - DAY);
  const leave = ({ address: who }: User) => {
    for (const [token, user] of sessions) if (user.address === who) sessions.delete(token);
    metadata.delete(who);
    lists.delete(who);
    notifications.delete(who);
  };

  async function signIn(body: ApiSchemas['SignIn']): Promise<[number, unknown?]> {
    const challenge = codes.get(body.nonce);
    codes.delete(body.nonce);
    if (!challenge) return [401];
    const who = getAddress(body.address);
    const message = signInText(address, who, body.purpose, challenge);
    const signer = await recoverMessageAddress({ message, signature: body.signature as Hex });
    if (signer !== who) return [401];
    const token = `kiwi_${code(64)}`;
    sessions.set(token, { address: who, purpose: body.purpose });
    return [201, { token, expiresAt: at(now() + 30 * DAY) }];
  }

  function answerUser(
    question: string,
    search: URLSearchParams,
    token: string,
    user: User,
    body: unknown,
  ): [number, unknown?] {
    const stored = metadata.get(user.address);
    const [, contract = '', id = ''] =
      /^GET account\/nfts\/\d+\/(\w+)\/(\d+)\/picture$/.exec(question) ?? [];
    if (contract !== '') {
      const picture = shown.pictures.get(`${contract} ${id}`);
      return picture ? [200, picture] : [404];
    }
    switch (question) {
      case 'GET account/nfts': {
        const page = shown.nfts?.[search.get('page') ?? ''];
        return page ? [200, page] : [shown.nfts ? 503 : 404];
      }
      case 'DELETE me':
        leave(user);
        return [204];
      case 'DELETE auth/sessions/current':
        sessions.delete(token);
        return [204];
      case 'GET account/transfers':
        return [200, { transfers: shown.transfers, next: shown.next, since }];
      case 'GET account/approvals':
        return [200, { approvals: shown.approvals, unreachable: [], since }];
      case 'GET account/portfolio':
        return [
          200,
          { holdings: shown.holdings, totalUsd: '12.5', isComplete: true, unreachable: [] },
        ];
      case 'POST account/transactions':
        followed.push((body as ApiSchemas['Sent']).hash);
        return [204];
      case 'GET account/notifications':
        return [
          200,
          notifications.get(user.address) ?? {
            incoming: true,
            finished: true,
            approvals: true,
          },
        ];
      case 'PUT account/notifications':
        notifications.set(user.address, body as ApiSchemas['Notifications']);
        return [204];
      case 'GET connected-dapps':
        return [200, { lists: [...(lists.get(user.address) ?? [])].map(([, list]) => list) }];
      case 'GET metadata':
        return stored ? [200, stored] : [404];
      case 'PUT metadata': {
        const { basedOn, contents } = body as ApiSchemas['NewMetadata'];
        if (basedOn !== (stored?.version ?? 0)) return [409];
        metadata.set(user.address, { version: basedOn + 1, contents });
        return [200, { version: basedOn + 1 }];
      }
      default:
        return question.includes(' connected-dapps/')
          ? answerDevice(question, user, body as ApiSchemas['NewDeviceList'])
          : [404];
    }
  }

  /** The list of one device. */
  function answerDevice(
    question: string,
    { address }: { readonly address: string },
    body: ApiSchemas['NewDeviceList'],
  ): [number, unknown?] {
    const device = question.split('/')[1] ?? '';
    const own = lists.get(address) ?? new Map<string, ApiSchemas['DeviceList']>();
    lists.set(address, own);
    if (question.startsWith('DELETE')) {
      own.delete(device);
      return [204];
    }
    if (body.basedOn !== (own.get(device)?.version ?? 0)) return [409];
    const version = body.basedOn + 1;
    own.set(device, { device, version, contents: body.contents, updatedAt: at(now()) });
    return [200, { version }];
  }

  async function answer(
    question: string,
    search: URLSearchParams,
    headers: Headers,
    text: string,
  ): Promise<[number, unknown?]> {
    const body: unknown = text === '' ? undefined : JSON.parse(text);
    switch (question) {
      case 'GET networks':
        return [
          200,
          { networks: shown.networks.map((chainId) => ({ chainId, completeSince: since })) },
        ];
      case 'GET prices':
        return [200, { prices: shown.prices }];
      case 'GET tokens':
        return [200, { tokens: shown.tokens }];
      case 'POST auth/challenges': {
        const challenge = {
          nonce: code(32),
          issuedAt: at(now()),
          expiresAt: at(now() + 300_000),
        };
        codes.set(challenge.nonce, challenge);
        return [201, challenge];
      }
      case 'POST auth/sessions':
        return signIn(body as ApiSchemas['SignIn']);
      default: {
        const token = headers.get('authorization')?.replace('Bearer ', '') ?? '';
        const user = sessions.get(token);
        const needs: Purpose = /metadata|connected-dapps/.test(question) ? 'metadata' : 'account';
        const isAllowed = question.startsWith('DELETE') || user?.purpose === needs;
        return user && isAllowed ? answerUser(question, search, token, user, body) : [401];
      }
    }
  }

  const fetch: typeof globalThis.fetch = async (url, request) => {
    const { href, pathname, searchParams } = new URL(url as string);
    if (!href.startsWith(address)) throw new TypeError('Failed to fetch');
    const question = `${request?.method ?? 'GET'} ${pathname.replace('/api/v1/', '')}`;
    const text = (request?.body as string | undefined) ?? '';
    asked.push(question);
    received.push(`${href} ${text}`);
    await before.answer?.(question);
    const headers = new Headers(request?.headers);
    const [status, value] = await answer(question, searchParams, headers, text);
    if (value instanceof Uint8Array) return new Response(value as Uint8Array<ArrayBuffer>);
    return new Response(value === undefined ? null : JSON.stringify(value), { status });
  };

  return {
    address,
    fetch,
    asked,
    received,
    followed,
    shown,
    before,
    sessions,
    metadata,
    lists,
    notifications,
  };
}

export type FakeServices = ReturnType<typeof fakeServices>;

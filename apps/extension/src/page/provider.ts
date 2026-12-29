// Runs inside every web page that Kiwi may talk to, in the same world as the code of the page. So the page can read,
// replace and misuse everything here, and nothing in this file protects the user. The service worker does that.

import { CODES, HELLO, type PageMessage, type PageRequest, type Problem } from './wire.ts';

type Listener = (value: unknown) => void;

/** The kind of error that EIP-1193 asks for. */
class ProviderError extends Error {
  override readonly name = 'ProviderRpcError';
  readonly code: number;
  readonly data?: unknown;

  constructor({ code, message, data }: Problem) {
    super(message);
    this.code = code;
    if (data !== undefined) this.data = data;
  }
}

/** Kiwi's mark. Websites show it in their list of wallets. */
const ICON = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><rect width="128" height="128" rx="28" fill="#0b0d0a"/><g transform="translate(16 16) scale(4)" fill="#c8f03c"><path d="M9.5 2h5L8 22H3z"/><path d="M17 2h4l-6.5 20h-4z" opacity=".55"/></g></svg>',
)}`;

/** The provider that websites talk to, as in EIP-1193. */
function createProvider(line: MessagePort) {
  const listeners = new Map<string, Set<Listener>>();
  const waiting = new Map<number, (message: PageMessage & { id: number }) => void>();
  let lastId = 0;
  let isConnected = false;

  const emit = (event: string, value: unknown) => {
    for (const listener of [...(listeners.get(event) ?? [])]) {
      // A mistake in one listener must not keep the others from hearing it. The page still finds it in its console.
      try {
        listener(value);
      } catch (error) {
        reportError(error);
      }
    }
  };

  const ask = (method: string, params: unknown): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const id = ++lastId;
      waiting.set(id, (message) => {
        if ('error' in message) reject(new ProviderError(message.error));
        else resolve('result' in message ? message.result : undefined);
      });
      line.postMessage({ id, method, params } satisfies PageRequest);
    });

  /** The first answer shows that Kiwi is there, and the last one may show that it is gone. */
  const noteConnection = (error: Problem | undefined) => {
    const isThere = error?.code !== CODES.disconnected;
    if (isThere === isConnected) return;
    isConnected = isThere;
    if (error && !isThere) {
      emit('disconnect', new ProviderError(error));
      return;
    }
    void ask('eth_chainId', []).then(
      (chainId) => {
        emit('connect', { chainId });
      },
      () => undefined,
    );
  };

  line.onmessage = ({ data }: MessageEvent<PageMessage>) => {
    if ('event' in data) {
      emit(data.event, data.value);
      return;
    }
    const settle = waiting.get(data.id);
    waiting.delete(data.id);
    settle?.(data);
    noteConnection('error' in data ? data.error : undefined);
  };

  const provider = {
    isKiwi: true,
    isConnected: () => isConnected,

    async request(input: unknown): Promise<unknown> {
      const { method, params } = (input ?? {}) as { method?: unknown; params?: unknown };
      if (typeof method !== 'string' || method === '') {
        throw new ProviderError({
          code: CODES.invalidParams,
          message: 'A request needs a method.',
        });
      }
      let plain: unknown;
      try {
        // Only JSON gets through. Anything else would be lost without a word.
        plain = JSON.parse(JSON.stringify(params ?? []));
      } catch {
        throw new ProviderError({ code: CODES.invalidParams, message: 'The params are not JSON.' });
      }
      return ask(method, plain);
    },

    on(event: string, listener: Listener) {
      const all = listeners.get(event) ?? new Set();
      listeners.set(event, all.add(listener));
      return provider;
    },
    removeListener(event: string, listener: Listener) {
      listeners.get(event)?.delete(listener);
      return provider;
    },
  };
  return provider;
}

const { port1, port2 } = new MessageChannel();
// A line of their own. Other scripts in the page cannot listen in, as they could with ordinary messages.
window.postMessage(HELLO, window.location.origin, [port2]);
const provider = createProvider(port1);

// EIP-6963: websites ask which wallets there are, and the user chooses one of them.
const detail = Object.freeze({
  info: Object.freeze({
    uuid: crypto.randomUUID(),
    name: 'Kiwi Wallet',
    icon: ICON,
    rdns: 'app.vercel.kiwiwallet',
  }),
  provider,
});
const announce = () => {
  window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }));
};
window.addEventListener('eip6963:requestProvider', announce);
announce();

// Older websites only look here. If another wallet is already there, it stays, and another one can take the place.
if (!('ethereum' in window)) {
  Object.defineProperty(window, 'ethereum', {
    value: provider,
    configurable: true,
    enumerable: true,
    writable: true,
  });
}

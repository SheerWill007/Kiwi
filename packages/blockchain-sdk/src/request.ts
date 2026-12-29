import { Reverted, ServerProblem } from './errors.ts';

/** Far more than any answer Kiwi asks for. Without a limit, a server could fill the memory. */
const MAX_ANSWER = 2_000_000;

export interface RequestOptions {
  /** Tests put their own servers here. */
  readonly fetch?: typeof fetch;
  readonly WebSocket?: typeof WebSocket;
  /** Milliseconds until a server counts as silent. */
  readonly timeout?: number;
}

const TIMEOUT = 8_000;

/**
 * Asks one server one question and returns the answer as it came. Whoever runs the server can answer anything,
 * so nothing may be used before a function from read.ts has checked it.
 */
export async function requestFrom(
  server: string,
  method: string,
  params: readonly unknown[],
  options: RequestOptions,
): Promise<unknown> {
  const { status, contents } = await exchange(
    server,
    { method: 'POST', body: { jsonrpc: '2.0', id: 1, method, params } },
    options,
  );
  const answer = parse(contents);
  if (status === 429) throw new ServerProblem('limit');
  if (status === 401 || status === 403) throw new ServerProblem('refused');
  if (answer === undefined) throw new ServerProblem('nonsense');
  if (answer['error'] !== undefined && answer['error'] !== null) throw toProblem(answer['error']);
  if (answer['jsonrpc'] !== '2.0' || answer['id'] !== 1 || answer['result'] === undefined) {
    throw new ServerProblem('nonsense');
  }
  return answer['result'];
}

export interface ServicesRequest {
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** Proves who is asking. It goes into a header, never into the address. */
  readonly token?: string;
  readonly body?: unknown;
}

/**
 * Asks the optional server of Kiwi. It answers with a status and usually with JSON. Nothing may be used before a
 * function from read.ts has checked it, just like the answers of nodes.
 */
export async function askServices(
  address: string,
  request: ServicesRequest,
  options: RequestOptions,
): Promise<{ readonly status: number; readonly value: Record<string, unknown> | undefined }> {
  const { status, contents } = await exchange(address, request, options);
  return { status, value: parse(contents) };
}

/** Loads a file from there. Whoever asks for it has to check what it is. */
export async function loadFile(
  address: string,
  token: string,
  most: number,
  options: RequestOptions,
): Promise<{ readonly status: number; readonly file: Uint8Array<ArrayBuffer> }> {
  const { status, contents } = await exchange(address, { method: 'GET', token }, options, most);
  return { status, file: contents };
}

/** Chrome stops a service worker after 30 seconds without a message, and the connection with it. */
const KEEP_ALIVE = 20_000;
/** Far more than any news. */
const MAX_NEWS = 2_000;

interface Listener {
  /** The first thing to say. The address must not contain it, because servers write addresses into their logs. */
  readonly hello: string;
  readonly onMessage: (text: string) => void;
  /** The connection is gone, or there never was one. */
  readonly onEnd: () => void;
}

/** Keeps a connection open, so that the optional server can say when there is news. Returns how to end it. */
export function listenTo(
  address: string,
  { hello, onMessage, onEnd }: Listener,
  { WebSocket = globalThis.WebSocket }: RequestOptions,
): () => void {
  const socket = new WebSocket(address);
  const timer = setInterval(() => {
    if (socket.readyState === socket.OPEN) socket.send('{}');
  }, KEEP_ALIVE);
  let isOver = false;
  const end = () => {
    if (isOver) return;
    isOver = true;
    clearInterval(timer);
    onEnd();
  };
  socket.onopen = () => {
    socket.send(hello);
  };
  socket.onmessage = ({ data }: { readonly data: unknown }) => {
    if (!isOver && typeof data === 'string' && data.length <= MAX_NEWS) onMessage(data);
  };
  socket.onclose = end;
  socket.onerror = end;
  return () => {
    end();
    socket.close();
  };
}

async function exchange(
  address: string,
  { method, token, body }: ServicesRequest,
  { fetch = globalThis.fetch, timeout = TIMEOUT }: RequestOptions,
  most = MAX_ANSWER,
): Promise<{ status: number; contents: Uint8Array<ArrayBuffer> }> {
  try {
    const response = await fetch(address, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeout),
      // The user chose this server. It cannot pass the request on to another one.
      redirect: 'error',
      // Nothing that identifies the user, and nothing on disk.
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
    });
    return { status: response.status, contents: await readAll(response, most) };
  } catch (error) {
    throw error instanceof ServerProblem ? error : new ServerProblem('silent');
  }
}

async function readAll(response: Response, most: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = response.body?.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = (await reader?.read()) ?? { done: true, value: undefined };
    if (done) break;
    size += value.length;
    if (size > most) {
      await reader?.cancel();
      throw new ServerProblem('nonsense');
    }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  parts.reduce((at, part) => {
    all.set(part, at);
    return at + part.length;
  }, 0);
  return all;
}

function parse(contents: Uint8Array): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(contents));
    return typeof value === 'object' && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A contract says no, or breaks. Programs for servers have different words for that, but it is never the fault of the
 * server, so another one would say the same.
 */
const FAILS =
  /^(?:execution reverted|vm exception|vm execution error|evm error|invalid opcode|out of gas|gas required exceeds)/;

/** Servers do not agree on codes. Only the one for a contract that says no is the same everywhere. */
function toProblem(error: unknown): Error {
  const { code, message, data } = error as { code?: unknown; message?: unknown; data?: unknown };
  const said = typeof message === 'string' ? message.slice(0, 300) : '';
  const text = said.toLowerCase();
  if (code === 3 || FAILS.test(text)) {
    return new Reverted(said, typeof data === 'string' ? data : undefined);
  }
  return new ServerProblem(
    /rate limit|too many|limit exceeded/.test(text) ? 'limit' : 'refused',
    text,
  );
}

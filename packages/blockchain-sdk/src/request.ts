import { Reverted, ServerProblem } from './errors.ts';

/** Far more than any answer Kiwi asks for. Without a limit, a server could fill the memory. */
const MAX_ANSWER = 2_000_000;

export interface RequestOptions {
  /** Tests put their own servers here. */
  readonly fetch?: typeof fetch;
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
  const { status, text } = await post(server, method, params, options);
  const answer = parse(text);
  if (status === 429) throw new ServerProblem('limit');
  if (status === 401 || status === 403) throw new ServerProblem('refused');
  if (answer === undefined) throw new ServerProblem('nonsense');
  if (answer['error'] !== undefined && answer['error'] !== null) throw toProblem(answer['error']);
  if (answer['jsonrpc'] !== '2.0' || answer['id'] !== 1 || answer['result'] === undefined) {
    throw new ServerProblem('nonsense');
  }
  return answer['result'];
}

async function post(
  server: string,
  method: string,
  params: readonly unknown[],
  { fetch = globalThis.fetch, timeout = TIMEOUT }: RequestOptions,
): Promise<{ status: number; text: string }> {
  try {
    const response = await fetch(server, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(timeout),
      // The user chose this server. It cannot pass the request on to another one.
      redirect: 'error',
      // Nothing that identifies the user, and nothing on disk.
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
    });
    return { status: response.status, text: await readText(response) };
  } catch (error) {
    throw error instanceof ServerProblem ? error : new ServerProblem('silent');
  }
}

async function readText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.length;
    if (size > MAX_ANSWER) {
      await reader.cancel();
      throw new ServerProblem('nonsense');
    }
    text += decoder.decode(value, { stream: true });
  }
}

function parse(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Servers do not agree on codes. Only a contract that says no is the same everywhere. */
function toProblem(error: unknown): Error {
  const { code, message } = error as { code?: unknown; message?: unknown };
  const text = typeof message === 'string' ? message.slice(0, 300).toLowerCase() : '';
  if (code === 3 || text.startsWith('execution reverted')) return new Reverted();
  return new ServerProblem(
    /rate limit|too many|limit exceeded/.test(text) ? 'limit' : 'refused',
    text,
  );
}

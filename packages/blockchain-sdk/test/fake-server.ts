import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

type Answer = (params: readonly unknown[]) => unknown;

/** What each method answers: a value, a function that makes one, or `error()`. */
export type Answers = Record<string, unknown>;

class RpcError {
  readonly body: { code: number; message: string };
  constructor(code: number, message: string) {
    this.body = { code, message };
  }
}
export const error = (code: number, message: string) => new RpcError(code, message);

interface Options {
  /** Answers everything in a way that is no JSON-RPC, such as a web page or nothing at all. */
  readonly instead?: (response: ServerResponse) => void;
}

/** A server on this computer that speaks JSON-RPC, like a blockchain node. */
export async function fakeServer(given: Answers = {}, { instead }: Options = {}) {
  // A copy, so that a test can change what one server says without changing the others.
  const answers = { ...given };
  const requests: string[] = [];
  const bodies: unknown[] = [];
  const headers: Record<string, unknown>[] = [];

  const server = createServer((request, response) => {
    let text = '';
    request.on('data', (data: Buffer) => (text += data.toString()));
    request.on('end', () => {
      response.setHeader('access-control-allow-origin', '*');
      response.setHeader('access-control-allow-headers', 'content-type');
      if (request.method === 'OPTIONS') return void response.end();

      const body = text === '' ? {} : (JSON.parse(text) as { method?: string; params?: unknown[] });
      requests.push(body.method ?? `${String(request.method)} ${String(request.url)}`);
      bodies.push(body);
      headers.push(request.headers);
      if (instead) {
        instead(response);
        return;
      }

      const methodName = body.method ?? '';
      const hasMethod = Object.prototype.hasOwnProperty.call(answers, methodName);
      const answer = hasMethod ? answers[methodName] : undefined;
      const value =
        typeof answer === 'function'
          ? (answer as Answer)(body.params ?? [])
          : (answer ?? error(-32601, 'the method does not exist'));
      const result = value instanceof RpcError ? { error: value.body } : { result: value };
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ jsonrpc: '2.0', id: 1, ...result }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`,
    /** The methods it was asked for, in order. */
    requests,
    bodies,
    headers,
    answers,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}

export type FakeServer = Awaited<ReturnType<typeof fakeServer>>;

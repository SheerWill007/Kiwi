import {
  createServer,
  type IncomingMessage,
  type RequestListener,
  type ServerResponse,
} from 'node:http';

import { listen } from './ports.ts';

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
  readonly instead?: (response: ServerResponse, request: IncomingMessage, body: unknown) => void;
}

/**
 * All fake servers of a test file are one real server, where each has its own path. When `fetch` talked to many
 * servers one after the other, Node 24.15 on Windows sometimes crashed. With a single one it never did.
 */
const paths = new Map<string, RequestListener>();
let address: Promise<string> | undefined;

async function openServer(): Promise<string> {
  const server = createServer((request, response) => {
    const answer = paths.get(request.url?.split('/')[1] ?? '');
    if (typeof answer === 'function') answer(request, response);
    // As if there was no server.
    else request.destroy();
  });
  // Tests do not have to wait for it at the end.
  server.unref();
  return `http://127.0.0.1:${String(await listen(server))}/`;
}

/** A server on this computer that speaks JSON-RPC, like a blockchain node. */
export async function fakeServer(given: Answers = {}, { instead }: Options = {}) {
  // A copy, so that a test can change what one server says without changing the others. A map, so that a request
  // can only reach what a test has put here.
  const answers = new Map(Object.entries(given));
  const requests: string[] = [];
  const bodies: unknown[] = [];
  const headers: Record<string, unknown>[] = [];

  const open = new Set<ServerResponse>();

  const path = String(paths.size + 1);
  paths.set(path, (request, response) => {
    open.add(response);
    response.on('close', () => open.delete(response));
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
        instead(response, request, body);
        return;
      }

      const answer = answers.get(body.method ?? '');
      const value =
        typeof answer === 'function'
          ? (answer as Answer)(body.params ?? [])
          : (answer ?? error(-32601, 'the method does not exist'));
      const result = value instanceof RpcError ? { error: value.body } : { result: value };
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ jsonrpc: '2.0', id: 1, ...result }));
    });
  });

  address ??= openServer();
  return {
    url: `${await address}${path}/`,
    /** The methods it was asked for, in order. */
    requests,
    bodies,
    headers,
    answers,
    close: () => {
      paths.set(path, (request) => request.destroy());
      for (const response of open) response.destroy();
    },
  };
}

export type FakeServer = Awaited<ReturnType<typeof fakeServer>>;

import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

import { build } from 'vite';
import { type WebSocket as Socket, WebSocketServer } from 'ws';

import { listen } from '../../../packages/blockchain-sdk/test/ports.ts';
import { fakeHints } from '../../../packages/walletconnect/test/fake-hints.ts';
import { FakeRelay } from '../../../packages/walletconnect/test/fake-relay.ts';

/** Plays the part of WalletConnect's servers on this computer: the relay, and the one that knows about websites. */
export async function startWalletConnect() {
  const relay = new FakeRelay();
  const hints = fakeHints();
  const sockets = new Set<Socket>();
  const server = createServer((request, response) => {
    const isKey = request.url === '/v3/public-key';
    response.writeHead(isKey ? 200 : 404, { 'content-type': 'application/json' });
    response.end(JSON.stringify(isKey ? hints.answer() : {}));
  });
  const lines = new WebSocketServer({ server });
  lines.on('connection', (socket, request) => {
    const line = relay.connect(`ws://${host}${request.url ?? ''}`, (text) => {
      socket.send(text);
    });
    if (!line) {
      socket.close();
      return;
    }
    sockets.add(socket);
    socket.on('message', (data) => {
      line.receive((data as Buffer).toString());
    });
    socket.on('close', () => {
      sockets.delete(socket);
      line.leave();
    });
  });
  const host = `127.0.0.1:${String(await listen(server))}`;
  return {
    host,
    relay,
    hints,
    /** Breaks every connection, also those of apps. */
    drop: () => {
      for (const socket of sockets) socket.terminate();
    },
    close: () => {
      for (const socket of sockets) socket.terminate();
      lines.close();
      server.close();
    },
  };
}

/** Builds a copy of the extension that talks to these servers instead of the real ones. */
export async function buildFor(host: string, folder: string): Promise<void> {
  const settings = {
    // Otherwise React brings everything that it only needs in tests.
    NODE_ENV: 'production',
    KIWI_WALLETCONNECT_PROJECT_ID: '0123456789abcdef0123456789abcdef',
    KIWI_WALLETCONNECT_STAND_IN: host,
  };
  const before = { ...process.env };
  Object.assign(process.env, settings);
  try {
    await build({
      root: fileURLToPath(new URL('..', import.meta.url)),
      logLevel: 'warn',
      build: { outDir: folder, emptyOutDir: true },
    });
  } finally {
    process.env = before;
  }
}

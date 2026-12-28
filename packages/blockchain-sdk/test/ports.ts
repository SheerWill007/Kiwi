import { type AddressInfo, createServer, type Server } from 'node:net';

/** `fetch` and browsers refuse these on principle: https://fetch.spec.whatwg.org/#port-blocking */
const REFUSED = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669,
  6679, 6697, 10080,
]);

/** Opens a server on this computer. Windows chooses its port, and sometimes it is one of those above. */
export async function listen(server: Server): Promise<number> {
  for (;;) {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    if (!REFUSED.has(port)) return port;
    await new Promise((resolve) => server.close(resolve));
  }
}

/** A port that nobody uses right now, for a program that opens it by itself. */
export async function freePort(): Promise<number> {
  const server = createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

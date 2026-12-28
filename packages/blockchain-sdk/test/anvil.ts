import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { listen } from './ports.ts';

const INSTALLED = [
  join(homedir(), '.foundry/bin/anvil'),
  join(homedir(), '.foundry/bin/anvil.exe'),
].find((path) => existsSync(path));

/** A blockchain on this computer, with the real rules. It needs Foundry: https://getfoundry.sh */
export async function startAnvil(...flags: string[]) {
  const port = await freePort();
  const url = `http://127.0.0.1:${String(port)}/`;
  const process = spawn(INSTALLED ?? 'anvil', ['--port', String(port), '--silent', ...flags], {
    stdio: 'ignore',
  });
  let problem = '';
  process.on('error', ({ message }) => (problem = message));

  async function rpc<T>(method: string, ...params: unknown[]): Promise<T> {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const { result, error } = (await response.json()) as { result: T; error?: { message: string } };
    if (error) throw new Error(`${method}: ${error.message}`);
    return result;
  }

  for (let tries = 0; ; tries++) {
    try {
      await rpc('eth_chainId');
      break;
    } catch {
      if (problem || tries > 200) throw new Error(`anvil did not start. ${problem}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  return {
    url,
    rpc,
    /** Makes a block out of everything that is waiting. */
    mine: () => rpc('evm_mine'),
    stop: () => {
      process.kill();
    },
  };
}

export type Anvil = Awaited<ReturnType<typeof startAnvil>>;

async function freePort(): Promise<number> {
  const server = createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

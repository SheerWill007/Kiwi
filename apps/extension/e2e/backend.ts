import { type ChildProcess, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { freePort } from '../../../packages/blockchain-sdk/test/ports.ts';

const PROGRAMS = fileURLToPath(new URL('../../../backend/target/debug/', import.meta.url));

/**
 * The real optional server: the API and the indexer, as `cargo build` made them. PostgreSQL and Redis come from
 * scripts/services.ts. `more` are settings beyond the usual ones.
 */
export async function startBackend(
  chainId: number,
  node: string,
  more: Readonly<Record<string, string>> = {},
) {
  const port = await freePort();
  const url = `http://127.0.0.1:${String(port)}/`;
  const environment = {
    ...process.env,
    KIWI_API_ADDR: `127.0.0.1:${String(port)}`,
    KIWI_PUBLIC_URL: url,
    KIWI_NETWORKS: String(chainId),
    [`KIWI_NODES_${String(chainId)}`]: node,
    // Tests do not bother other people's servers.
    KIWI_TOKEN_LISTS: 'none',
    KIWI_RPC_PROXY: 'on',
    RUST_LOG: 'info',
    ...more,
  };
  let log = '';
  const start = (name: string): ChildProcess => {
    const program = spawn(`${PROGRAMS}${name}`, { env: environment });
    for (const stream of [program.stdout, program.stderr]) {
      stream.on('data', (data: Buffer) => (log += data.toString()));
    }
    program.on('error', ({ message }) => (log += message));
    return program;
  };

  // One after the other, because both of them prepare the database.
  const api = start('rust-api');
  for (let tries = 0; ; tries++) {
    const isUp = await fetch(`${url}api/v1/health`).then(
      ({ ok }) => ok,
      () => false,
    );
    if (isUp) break;
    if (api.exitCode !== null || tries > 200) throw new Error(`The API did not start. ${log}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const indexer = start('blockchain-indexer');
  return {
    url,
    host: `127.0.0.1:${String(port)}`,
    /** Everything both programs have written so far. */
    log: () => log,
    stop: async () => {
      for (const program of [api, indexer]) {
        if (program.exitCode !== null || program.signalCode !== null) continue;
        const exited = new Promise((resolve) => program.once('exit', resolve));
        program.kill();
        await exited;
      }
    },
  };
}

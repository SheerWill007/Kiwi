// Starts PostgreSQL and Redis for development, on this computer only and with empty data.
//
//   node scripts/services.ts                    keeps them running until you press Ctrl+C
//   node ../scripts/services.ts cargo test      in backend/: runs one command with them, then stops them
//
// Nothing is started if DATABASE_URL and REDIS_URL are set, as on GitHub. Otherwise the programs come from the folder
// in KIWI_SERVICES, which is ~/kiwi-dev by default: PostgreSQL in postgresql/, Redis in redis/. With Docker, `docker
// compose --file infrastructure/docker/compose.yaml up postgres redis` does the same.

import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { globSync, mkdtempSync, rmSync } from 'node:fs';
import { type AddressInfo, connect, createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const [command, ...args] = process.argv.slice(2);
const folder = process.env['KIWI_SERVICES'] ?? join(homedir(), 'kiwi-dev');

if (process.env['DATABASE_URL'] !== undefined && process.env['REDIS_URL'] !== undefined) {
  process.exitCode = command === undefined ? 0 : await finish(spawnHere(command, args));
} else {
  const data = mkdtempSync(join(tmpdir(), 'kiwi-services-'));
  const postgres = await startPostgres(join(data, 'postgresql'));
  const redis = await startRedis(data);
  const environment = { DATABASE_URL: postgres.url, REDIS_URL: redis.url };
  const stop = async () => {
    await Promise.all([postgres.stop(), redis.stop()]);
    rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  try {
    if (command === undefined) {
      for (const [name, value] of Object.entries(environment)) console.log(`${name}=${value}`);
      await new Promise((resolve) => process.once('SIGINT', resolve).once('SIGTERM', resolve));
    } else {
      process.exitCode = await finish(spawnHere(command, args, environment));
    }
  } finally {
    await stop();
  }
}

async function startPostgres(data: string) {
  const programs = findFolder('postgresql/**/bin/{postgres,postgres.exe}');
  // The usual port during development, so that a file with settings stays valid.
  const port = command === undefined ? 55_432 : await freePort();
  await run(join(programs, 'initdb'), [
    ...['--pgdata', data, '--username', 'kiwi', '--auth', 'trust', '--encoding', 'UTF8'],
    ...['--locale', 'C', '--no-sync'],
  ]);
  // Losing this data does no harm, so it does not have to be safe on disk.
  const fast = ['fsync=off', 'full_page_writes=off', 'synchronous_commit=off'];
  const settings = [
    'listen_addresses=127.0.0.1',
    `port=${String(port)}`,
    'max_connections=200',
    ...fast,
  ];
  const process = spawn(
    join(programs, 'postgres'),
    ['-D', data, ...settings.flatMap((setting) => ['-c', setting])],
    { stdio: 'ignore' },
  );
  await answersOn(port, process);
  return {
    url: `postgres://kiwi@127.0.0.1:${String(port)}/postgres`,
    stop: () => run(join(programs, 'pg_ctl'), ['stop', '-D', data, '-m', 'immediate']),
  };
}

async function startRedis(data: string) {
  const programs = findFolder('redis/**/{redis-server,redis-server.exe}');
  const port = command === undefined ? 56_379 : await freePort();
  const process = spawn(
    join(programs, 'redis-server'),
    ['--port', String(port), '--bind', '127.0.0.1', '--save', '', '--appendonly', 'no'],
    { stdio: 'ignore', cwd: data },
  );
  await answersOn(port, process);
  return {
    url: `redis://127.0.0.1:${String(port)}/`,
    stop: async () => {
      process.kill();
      await finish(process);
    },
  };
}

function findFolder(pattern: string): string {
  const [program] = globSync(pattern, { cwd: folder });
  if (program === undefined) {
    throw new Error(`Found no ${pattern} in ${folder}. Set DATABASE_URL and REDIS_URL instead.`);
  }
  return join(folder, program, '..');
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function answersOn(port: number, process: ChildProcess): Promise<void> {
  for (let tries = 0; tries < 300; tries++) {
    if (process.exitCode !== null) break;
    const isOpen = await new Promise<boolean>((resolve) => {
      const socket = connect(port, '127.0.0.1');
      const end = (result: boolean) => {
        socket.destroy();
        resolve(result);
      };
      socket.once('connect', () => {
        end(true);
      });
      socket.once('error', () => {
        end(false);
      });
      socket.setTimeout(1000, () => {
        end(false);
      });
    });
    if (isOpen) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Nothing answers on port ${String(port)}.`);
}

function spawnHere(name: string, given: string[], environment: Record<string, string> = {}) {
  return spawn(name, given, { stdio: 'inherit', env: { ...process.env, ...environment } });
}

function finish(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve(child.exitCode ?? 1);
    child.once('exit', (code) => {
      resolve(code ?? 1);
    });
    child.once('error', reject);
  });
}

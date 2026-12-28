// Fails if backend/Cargo.lock contains a crate version less than 3 days old.
// Cargo has no setting for this. pnpm applies the same rule to npm packages by itself.

import { readFile } from 'node:fs/promises';

const MINIMUM_AGE_DAYS = 3;
const DAY = 24 * 60 * 60 * 1000;
const CRATES_IO = 'registry+https://github.com/rust-lang/crates.io-index';
const PARALLEL_REQUESTS = 16;

export interface LockedCrate {
  name: string;
  version: string;
  /** Missing for crates in this workspace. */
  source: string | undefined;
}

export interface Release {
  vers: string;
  yanked: boolean;
  pubtime?: string;
}

export function parseLockfile(text: string): LockedCrate[] {
  return text
    .split('[[package]]')
    .slice(1)
    .map((block) => {
      const field = (key: string) => new RegExp(`^${key} = "([^"]+)"`, 'm').exec(block)?.[1];
      const name = field('name');
      const version = field('version');
      if (name === undefined || version === undefined) {
        throw new Error(`Cannot read this Cargo.lock entry:\n${block}`);
      }
      return { name, version, source: field('source') };
    });
}

/** Where the crates.io index keeps a crate: https://doc.rust-lang.org/cargo/reference/registry-index.html */
export function indexPath(name: string): string {
  const lower = name.toLowerCase();
  if (lower.length <= 2) return `${String(lower.length)}/${lower}`;
  if (lower.length === 3) return `3/${lower.slice(0, 1)}/${lower}`;
  return `${lower.slice(0, 2)}/${lower.slice(2, 4)}/${lower}`;
}

/** Returns what is wrong with a locked crate, or undefined if it is old enough. */
export function findProblem(
  crate: LockedCrate,
  releases: Release[],
  now: number,
): string | undefined {
  const label = `${crate.name} ${crate.version}`;
  const isOldEnough = (release: Release) =>
    release.pubtime !== undefined && now - Date.parse(release.pubtime) >= MINIMUM_AGE_DAYS * DAY;

  const release = releases.find(({ vers }) => vers === crate.version);
  if (release?.pubtime === undefined) return `${label}: crates.io gives no publish date`;
  if (isOldEnough(release)) return undefined;

  const older = releases.filter((r) => !r.yanked && !r.vers.includes('-') && isOldEnough(r)).at(-1);
  const fix = older
    ? `. Try: cargo update ${crate.name}@${crate.version} --precise ${older.vers}`
    : '';
  return `${label}: published ${release.pubtime}, less than ${String(MINIMUM_AGE_DAYS)} days ago${fix}`;
}

/** Waits before each new attempt, in milliseconds. */
const PAUSES = [1_000, 5_000, 15_000];

/**
 * Tries again if something fails. There is one request for every crate, so now and then one gets lost, and that says
 * nothing about our packages.
 */
export async function retry<T>(action: () => Promise<T>, pauses = PAUSES): Promise<T> {
  for (const pause of pauses) {
    try {
      return await action();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  }
  return action();
}

async function fetchReleases(name: string): Promise<Release[]> {
  const response = await fetch(`https://index.crates.io/${indexPath(name)}`, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`crates.io index answered ${String(response.status)} for ${name}`);
  }
  const lines = (await response.text()).trim().split('\n');
  return lines.map((line) => JSON.parse(line) as Release);
}

async function main(): Promise<void> {
  const lockfile = new URL('../backend/Cargo.lock', import.meta.url);
  const crates = parseLockfile(await readFile(lockfile, 'utf8')).filter((c) => c.source);
  const now = Date.now();
  const problems: string[] = [];

  const queue = [...crates];
  const worker = async () => {
    for (let crate = queue.pop(); crate; crate = queue.pop()) {
      const problem =
        crate.source === CRATES_IO
          ? findProblem(crate, await retry(() => fetchReleases(crate.name)), now)
          : `${crate.name} ${crate.version}: not from crates.io, so its age cannot be checked`;
      if (problem) problems.push(problem);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_REQUESTS }, worker));

  if (problems.length > 0) {
    console.error(problems.sort().join('\n'));
    process.exitCode = 1;
    return;
  }
  console.log(
    `All ${String(crates.length)} crates are at least ${String(MINIMUM_AGE_DAYS)} days old.`,
  );
}

if (import.meta.main) await main();

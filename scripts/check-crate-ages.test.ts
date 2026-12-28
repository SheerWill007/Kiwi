import { describe, expect, test } from 'vitest';

import { findProblem, indexPath, parseLockfile, retry } from './check-crate-ages.ts';

const now = Date.parse('2026-01-10T12:00:00Z');
const release = (vers: string, pubtime: string, yanked = false) => ({ vers, pubtime, yanked });
const locked = { name: 'example', version: '1.2.0', source: 'registry' };

describe('findProblem', () => {
  test('accepts a version published exactly 3 days ago', () => {
    expect(findProblem(locked, [release('1.2.0', '2026-01-07T12:00:00Z')], now)).toBeUndefined();
  });

  test('refuses a version a second younger, and suggests the newest usable one', () => {
    const releases = [
      release('1.0.0', '2025-01-01T00:00:00Z'),
      release('1.1.0', '2025-06-01T00:00:00Z'),
      release('1.1.1', '2025-07-01T00:00:00Z', true),
      release('1.2.0-beta.1', '2025-08-01T00:00:00Z'),
      release('1.2.0', '2026-01-07T12:00:01Z'),
    ];

    const problem = findProblem(locked, releases, now);

    expect(problem).toContain('less than 3 days ago');
    expect(problem).toContain('cargo update example@1.2.0 --precise 1.1.0');
  });

  test('refuses a version it cannot date', () => {
    expect(findProblem(locked, [], now)).toContain('no publish date');
    expect(findProblem(locked, [{ vers: '1.2.0', yanked: false }], now)).toContain(
      'no publish date',
    );
  });
});

test('parseLockfile reads names, versions and sources', () => {
  const text = `version = 4

[[package]]
name = "rust-api"
version = "0.1.0"
dependencies = ["serde"]

[[package]]
name = "serde"
version = "1.0.0"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "abc"
`;

  expect(parseLockfile(text)).toEqual([
    { name: 'rust-api', version: '0.1.0', source: undefined },
    {
      name: 'serde',
      version: '1.0.0',
      source: 'registry+https://github.com/rust-lang/crates.io-index',
    },
  ]);
});

test.each([
  ['a', '1/a'],
  ['ab', '2/ab'],
  ['syn', '3/s/syn'],
  ['Serde', 'se/rd/serde'],
])('indexPath finds %s', (name, path) => {
  expect(indexPath(name)).toBe(path);
});

describe('a request that gets lost', () => {
  /** Fails as often as given, then answers. */
  const flaky = (failures: number) => {
    let attempts = 0;
    return () =>
      ++attempts <= failures
        ? Promise.reject(new Error(`attempt ${String(attempts)}`))
        : Promise.resolve(attempts);
  };

  test('is sent again', async () => {
    expect(await retry(flaky(0), [0, 0])).toBe(1);
    expect(await retry(flaky(2), [0, 0])).toBe(3);
  });

  test('is an error in the end, and never counts as an answer', async () => {
    await expect(retry(flaky(3), [0, 0])).rejects.toThrow('attempt 3');
  });
});

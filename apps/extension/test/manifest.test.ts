// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

import { version } from '../package.json';

const publicFile = (path: string) => new URL(`../public/${path}`, import.meta.url);
const manifest = JSON.parse(readFileSync(publicFile('manifest.json'), 'utf8')) as Record<
  string,
  unknown
>;

test('asks the browser for nothing', () => {
  // Phase 7 adds what dApp connections need. Each addition must be justified here.
  const known = [
    'action',
    'content_security_policy',
    'description',
    'icons',
    'manifest_version',
    'name',
    'short_name',
    'version',
  ];

  expect(Object.keys(manifest).sort()).toEqual(known);
});

test('has the same version as the package', () => {
  expect(manifest['version']).toBe(version);
});

test('points at icons that exist', () => {
  for (const path of Object.values(manifest['icons'] as Record<string, string>)) {
    expect(existsSync(publicFile(path)), path).toBe(true);
  }
});

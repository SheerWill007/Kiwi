// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

import { version } from '../package.json';

const publicFile = (path: string) => new URL(`../public/${path}`, import.meta.url);
const manifest = JSON.parse(readFileSync(publicFile('manifest.json'), 'utf8')) as Record<
  string,
  unknown
>;

test('asks the browser for no more than it needs', () => {
  // Phase 7 adds what dApp connections need. Each addition must be justified here.
  expect(manifest['permissions']).toEqual([
    'alarms', // Locks the wallet when its time is up, also while the service worker is stopped.
    'storage', // Keeps the encrypted vault, and the key to it in memory.
  ]);
  expect(manifest['optional_permissions']).toEqual([
    'notifications', // Says that a payment has arrived. Chrome asks when somebody turns that on.
  ]);
  // No access to websites, no code in web pages, and nobody else can send messages.
  expect(Object.keys(manifest).sort()).toEqual([
    'action',
    'background',
    'content_security_policy',
    'description',
    'icons',
    'manifest_version',
    'minimum_chrome_version',
    'name',
    'optional_permissions',
    'permissions',
    'short_name',
    'version',
  ]);
});

test('fits the limits of the Chrome Web Store', () => {
  expect(String(manifest['description']).length).toBeLessThanOrEqual(132);
});

test('has the same version as the package', () => {
  expect(manifest['version']).toBe(version);
});

test('points at icons that exist', () => {
  for (const path of Object.values(manifest['icons'] as Record<string, string>)) {
    expect(existsSync(publicFile(path)), path).toBe(true);
  }
});

import { utf8ToBytes } from '@noble/hashes/utils.js';
import { beforeAll, describe, expect, test } from 'vitest';

import { decodeVault } from '../src/vault/format.ts';
import {
  changePassword,
  createVault,
  type OpenVault,
  readVault,
  unlockVault,
} from '../src/vault/vault.ts';
import { rejectionCode } from './errors.ts';

const OLD = 'the old password';
const NEW = 'the new password';
const CONTENTS = utf8ToBytes('the secrets of a wallet');

describe('changing the password', () => {
  let before: OpenVault;
  let after: OpenVault;

  beforeAll(async () => {
    before = await createVault(OLD, CONTENTS);
    after = await changePassword(before.vault, OLD, NEW);
  });

  test('keeps the contents', async () => {
    expect(await readVault(after.vault, after.dataKey)).toEqual(CONTENTS);
  });

  test('locks out the old password', async () => {
    expect(await rejectionCode(unlockVault(after.vault, OLD))).toBe('wrong-password');
    expect(await unlockVault(after.vault, NEW)).toEqual(after.dataKey);
  });

  test('locks out the old data key, and shares nothing with the old vault', async () => {
    expect(await rejectionCode(readVault(after.vault, before.dataKey))).toBe('vault-damaged');
    const [one, two] = [decodeVault(before.vault), decodeVault(after.vault)];
    expect(two.kdf.salt).not.toEqual(one.kdf.salt);
    expect(two.key.iv).not.toEqual(one.key.iv);
    expect(two.contents.iv).not.toEqual(one.contents.iv);
  });

  test('needs the current password', async () => {
    expect(await rejectionCode(changePassword(before.vault, NEW, NEW))).toBe('wrong-password');
  });
});

test.each([
  ['nothing', ''],
  ['eleven characters', '12345678901'],
  // Twelve units of text, but only six characters.
  ['six emojis', '👍👍👍👍👍👍'],
])('a password cannot be %s', async (_, password) => {
  expect(await rejectionCode(createVault(password, CONTENTS))).toBe('password-too-short');
});

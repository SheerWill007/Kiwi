import { argon2id } from '@noble/hashes/argon2.js';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, expect, test } from 'vitest';

import { randomBytes } from '../src/bytes.ts';
import { decrypt, encrypt } from '../src/vault/cipher.ts';
import { decodeVault, encodeVault, type VaultParts } from '../src/vault/format.ts';
import { deriveWrappingKey, isWithinLimits, newKdfSettings } from '../src/vault/kdf.ts';
import { errorCode } from './errors.ts';
import gcm from './vectors/aes-256-gcm.json' with { type: 'json' };
import argon2 from './vectors/argon2id.json' with { type: 'json' };

describe('Argon2id', () => {
  test('the vector from RFC 9106', () => {
    const tag = argon2id(new Uint8Array(32).fill(1), new Uint8Array(16).fill(2), {
      m: 32,
      t: 3,
      p: 4,
      key: new Uint8Array(8).fill(3),
      personalization: new Uint8Array(12).fill(4),
      dkLen: 32,
    });
    expect(bytesToHex(tag)).toBe(
      '0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659',
    );
  });

  test.each(argon2.vectors)(
    '$memoryKiB KiB, $passes passes, parallelism $parallelism, from the reference implementation',
    ({ password, salt, hash, ...settings }) => {
      const key = deriveWrappingKey(password, { ...settings, salt: utf8ToBytes(salt) });
      expect(bytesToHex(key)).toBe(hash);
    },
  );

  const fast = { memoryKiB: 64, passes: 1, parallelism: 1, salt: new Uint8Array(16) };
  test('one password gives one key on every keyboard', () => {
    // é as one character, and as e with a separate accent.
    expect(deriveWrappingKey('caf\u00e9 cr\u00e8me', fast)).toEqual(
      deriveWrappingKey('cafe\u0301 cre\u0300me', fast),
    );
    expect(deriveWrappingKey('Password', fast)).not.toEqual(deriveWrappingKey('password', fast));
  });
});

describe('Argon2id settings', () => {
  test('new vaults use 64 MiB, 3 passes, parallelism 1 and a new 16-byte salt', () => {
    const { salt, ...settings } = newKdfSettings();
    expect(settings).toEqual({ memoryKiB: 65_536, passes: 3, parallelism: 1 });
    expect(salt).toHaveLength(16);
    expect(salt).not.toEqual(newKdfSettings().salt);
    expect(isWithinLimits(settings)).toBe(true);
  });

  test('can be raised later', () => {
    expect(isWithinLimits({ memoryKiB: 262_144, passes: 10, parallelism: 4 })).toBe(true);
  });
});

describe('AES-256-GCM', () => {
  test.each(gcm.vectors)('Wycheproof $tcId: $result $comment', async (vector) => {
    const { key, iv, aad, msg, ct, tag } = vector;
    const sealed = { iv: hexToBytes(iv), data: concatBytes(hexToBytes(ct), hexToBytes(tag)) };
    const plaintext = await decrypt(hexToBytes(key), sealed, hexToBytes(aad));
    expect(plaintext && bytesToHex(plaintext)).toBe(vector.result === 'valid' ? msg : undefined);
  });

  const key = randomBytes(32);
  const context = utf8ToBytes('context');
  const plaintext = utf8ToBytes('secret');

  test('opens only with the same key and context', async () => {
    const sealed = await encrypt(key, plaintext, context);
    expect(await decrypt(key, sealed, context)).toEqual(plaintext);
    expect(await decrypt(randomBytes(32), sealed, context)).toBeUndefined();
    expect(await decrypt(key, sealed, utf8ToBytes('Context'))).toBeUndefined();
  });

  test('never uses an IV twice', async () => {
    const all = await Promise.all(
      Array.from({ length: 200 }, () => encrypt(key, plaintext, context)),
    );
    expect(new Set(all.map(({ iv }) => bytesToHex(iv))).size).toBe(200);
  });

  test.each([0, 16, 24, 31, 33])('refuses a key of %i bytes', async (length) => {
    await expect(encrypt(randomBytes(length), plaintext, context)).rejects.toThrow(RangeError);
  });
});

describe('the vault format', () => {
  const parts: VaultParts = {
    kdf: newKdfSettings(),
    key: { iv: randomBytes(12), data: randomBytes(48) },
    contents: { iv: randomBytes(12), data: randomBytes(40) },
  };
  const text = encodeVault(parts);
  const parsed = JSON.parse(text) as Record<string, Record<string, unknown>>;

  test('reads back what it wrote', () => {
    expect(decodeVault(text)).toEqual(parts);
  });

  test.each([
    ['nothing', ''],
    ['text', 'hello'],
    ['cut-off JSON', text.slice(0, -1)],
    ['a list', '[]'],
    ['null', 'null'],
    ['a number', '1'],
    ['an empty object', '{}'],
    ['another format', JSON.stringify({ ...parsed, format: 'other' })],
    ['an enormous file', `${text}${' '.repeat(5_000_000)}`],
  ])('does not take %s for a vault', (_, other) => {
    expect(errorCode(() => decodeVault(other))).toBe('vault-unreadable');
  });

  test.each([0, 2, '1', null, undefined])('says that version %s needs another Kiwi', (version) => {
    expect(errorCode(() => decodeVault(JSON.stringify({ ...parsed, version })))).toBe(
      'vault-version',
    );
  });

  test.each([
    ['kdf', 'memoryKiB', [65_535, 262_145, 2 ** 32, 0, -65_536, 65_536.5, '65536', null, true]],
    ['kdf', 'passes', [0, 2, 11, 2 ** 31, '3', [3], null]],
    ['kdf', 'parallelism', [0, 5, 1.5, '1', null]],
    ['kdf', 'name', ['argon2i', 'argon2d', 'pbkdf2', 'none', '', null]],
    ['kdf', 'salt', ['', '00', '0'.repeat(30), '0'.repeat(34), 'zz'.repeat(16), null, []]],
    ['key', 'iv', ['', '00', '0'.repeat(22), '0'.repeat(26), null]],
    ['key', 'data', ['', '0'.repeat(94), '0'.repeat(98), 'AB'.repeat(48), null]],
    ['contents', 'iv', ['', '0'.repeat(32), null]],
    ['contents', 'data', ['', '0'.repeat(30), '0'.repeat(33), 'not hex', null, {}]],
  ])('refuses wrong values for %s.%s', (part, name, values) => {
    for (const value of values) {
      const changed = { ...parsed, [part]: { ...parsed[part], [name]: value } };
      expect(
        errorCode(() => decodeVault(JSON.stringify(changed))),
        JSON.stringify(value),
      ).toBe('vault-damaged');
    }
  });

  test.each(['the vault', 'kdf', 'key', 'contents'])(
    'refuses missing or unknown fields in %s',
    (part) => {
      const isWhole = part === 'the vault';
      const fields = Object.entries(isWhole ? parsed : (parsed[part] ?? {}));
      const decodeWith = (changed: [string, unknown][]) => {
        const level = Object.fromEntries(changed);
        const whole = isWhole ? level : { ...parsed, [part]: level };
        return errorCode(() => decodeVault(JSON.stringify(whole)));
      };
      expect(decodeWith(fields)).toBe('no error');
      expect(decodeWith([...fields, ['extra', 1]])).toBe('vault-damaged');
      for (const [name] of fields) {
        expect(decodeWith(fields.filter(([key]) => key !== name)), name).toMatch(/^vault-/);
      }
    },
  );
});

import { argon2Sync, createDecipheriv } from 'node:crypto';

import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { beforeAll, describe, expect, test } from 'vitest';

import { type Bytes, randomBytes } from '../src/bytes.ts';
import { decrypt, encrypt, type Sealed } from '../src/vault/cipher.ts';
import { contextFor, decodeVault, encodeVault, type VaultParts } from '../src/vault/format.ts';
import { deriveWrappingKey, type KdfSettings, newKdfSettings } from '../src/vault/kdf.ts';
import {
  createVault,
  type OpenVault,
  readVault,
  unlockVault,
  writeVault,
} from '../src/vault/vault.ts';
import { rejectionCode } from './errors.ts';
import golden from './vectors/vault-v1.json' with { type: 'json' };

const PASSWORD = 'correct horse battery staple';
const CONTENTS = utf8ToBytes('the secrets of a wallet');

/** A vault under a random key instead of a password, which skips the slow part. */
async function quickVault(
  contents = CONTENTS,
  wrappingKey = randomBytes(32),
  kdf = newKdfSettings(),
) {
  const dataKey = randomBytes(32);
  const vault = encodeVault({
    kdf,
    key: await encrypt(wrappingKey, dataKey, contextFor('key', kdf)),
    contents: await encrypt(dataKey, contents, contextFor('contents', kdf)),
  });
  return { vault, dataKey, wrappingKey };
}

const edit = (vault: string, change: (parts: VaultParts) => Partial<VaultParts>) => {
  const parts = decodeVault(vault);
  return encodeVault({ ...parts, ...change(parts) });
};

/** Every copy of some bytes with one bit changed. */
const flips = (bytes: Bytes): Bytes[] =>
  Array.from(bytes, (_, index) => bytes.map((byte, at) => (at === index ? byte ^ 1 : byte)));

/** Every copy of a ciphertext with one bit changed, or a byte missing or added. */
const damage = ({ iv, data }: Sealed): Sealed[] => [
  ...flips(iv).map((changed) => ({ iv: changed, data })),
  ...flips(data).map((changed) => ({ iv, data: changed })),
  { iv, data: data.slice(1) },
  { iv, data: data.slice(0, -1) },
  { iv, data: Uint8Array.from([...data, 0]) },
];

/** Every way to change one setting to another that is within the limits. */
const otherSettings = (kdf: KdfSettings): KdfSettings[] => [
  { ...kdf, memoryKiB: kdf.memoryKiB + 1024 },
  { ...kdf, passes: kdf.passes + 1 },
  { ...kdf, parallelism: kdf.parallelism + 1 },
  ...flips(kdf.salt).map((salt) => ({ ...kdf, salt })),
];

describe('a vault', () => {
  let created: OpenVault;

  beforeAll(async () => {
    created = await createVault(PASSWORD, CONTENTS);
  });

  test('opens with its password', async () => {
    const dataKey = await unlockVault(created.vault, PASSWORD);
    expect(dataKey).toEqual(created.dataKey);
    expect(await readVault(created.vault, dataKey)).toEqual(CONTENTS);
  });

  test('does not open with a password that is almost right', async () => {
    expect(await rejectionCode(unlockVault(created.vault, `${PASSWORD} `))).toBe('wrong-password');
  });

  test('does not contain the password, the key or the contents', () => {
    for (const secret of [PASSWORD, bytesToHex(created.dataKey), bytesToHex(CONTENTS)]) {
      expect(created.vault).not.toContain(secret);
    }
    expect(created.vault).not.toContain(new TextDecoder().decode(CONTENTS));
  });

  test('opens without Kiwi, using the steps in docs/vault-format.md', () => {
    const file = JSON.parse(created.vault) as {
      kdf: { memoryKiB: number; passes: number; parallelism: number; salt: string };
      key: { iv: string; data: string };
      contents: { iv: string; data: string };
    };
    const { memoryKiB, passes, parallelism, salt } = file.kdf;
    const open = (key: Uint8Array, job: string, { iv, data }: { iv: string; data: string }) => {
      const settings = ['kiwi-vault', 1, job, 'argon2id', memoryKiB, passes, parallelism, salt];
      const bytes = Buffer.from(data, 'hex');
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'hex'));
      decipher.setAAD(Buffer.from(JSON.stringify(settings)));
      decipher.setAuthTag(bytes.subarray(-16));
      return Buffer.concat([decipher.update(bytes.subarray(0, -16)), decipher.final()]);
    };
    const wrappingKey = argon2Sync('argon2id', {
      message: PASSWORD.normalize('NFKC'),
      nonce: Buffer.from(salt, 'hex'),
      memory: memoryKiB,
      passes,
      parallelism,
      tagLength: 32,
    });
    const dataKey = open(wrappingKey, 'key', file.key);
    expect(open(dataKey, 'contents', file.contents)).toEqual(Buffer.from(CONTENTS));
  });

  test('made by the first version still opens', async () => {
    const dataKey = await unlockVault(golden.vault, golden.password);
    expect(bytesToHex(await readVault(golden.vault, dataKey))).toBe(golden.contents);
  });

  test('may use stronger settings than today', async () => {
    const kdf = { ...newKdfSettings(), passes: 4 };
    const { vault, dataKey } = await quickVault(CONTENTS, deriveWrappingKey(PASSWORD, kdf), kdf);
    expect(await unlockVault(vault, PASSWORD)).toEqual(dataKey);
  });
});

describe('a vault that someone changed', () => {
  test('does not open after any change to its contents', async () => {
    const { vault, dataKey } = await quickVault();
    const damaged = damage(decodeVault(vault).contents).map((contents) =>
      edit(vault, () => ({ contents })),
    );
    expect(damaged.length).toBeGreaterThan(50);
    const codes = await Promise.all(damaged.map((text) => rejectionCode(readVault(text, dataKey))));
    expect(new Set(codes)).toEqual(new Set(['vault-damaged']));
  });

  test('does not give up its data key after any change to it', async () => {
    const { vault, wrappingKey } = await quickVault();
    const { key, kdf } = decodeVault(vault);
    expect(await decrypt(wrappingKey, key, contextFor('key', kdf))).toBeDefined();
    for (const changed of damage(key)) {
      expect(await decrypt(wrappingKey, changed, contextFor('key', kdf))).toBeUndefined();
    }
  });

  test('does not open with other settings, even when the key is right', async () => {
    const { vault, dataKey, wrappingKey } = await quickVault();
    const { key, kdf } = decodeVault(vault);
    for (const other of otherSettings(kdf)) {
      expect(await decrypt(wrappingKey, key, contextFor('key', other))).toBeUndefined();
      const text = edit(vault, () => ({ kdf: other }));
      expect(await rejectionCode(readVault(text, dataKey))).toBe('vault-damaged');
    }
  });

  test('does not open when its parts are swapped or come from another vault', async () => {
    const [one, two] = await Promise.all([quickVault(), quickVault()]);
    const other = decodeVault(two.vault);
    const swapped = edit(one.vault, ({ contents }) => ({
      contents: { ...contents, iv: other.contents.iv },
    }));
    const foreign = edit(one.vault, () => ({ contents: other.contents }));
    expect(await rejectionCode(readVault(swapped, one.dataKey))).toBe('vault-damaged');
    for (const key of [one.dataKey, two.dataKey]) {
      expect(await rejectionCode(readVault(foreign, key))).toBe('vault-damaged');
    }
    // A key that is wrapped as "key" cannot be read as "contents".
    const { key, kdf } = decodeVault(one.vault);
    expect(await decrypt(one.wrappingKey, key, contextFor('contents', kdf))).toBeUndefined();
  });

  test('is refused at once if it asks for too little or too much work', async () => {
    const { vault } = await quickVault();
    const started = performance.now();
    for (const change of [
      { memoryKiB: 8 },
      { memoryKiB: 2 ** 31 },
      { passes: 1 },
      { passes: 2 ** 30 },
    ]) {
      const text = edit(vault, ({ kdf }) => ({ kdf: { ...kdf, ...change } }));
      expect(await rejectionCode(unlockVault(text, PASSWORD))).toBe('vault-damaged');
    }
    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe('writing new contents', () => {
  test('keeps the password and encrypts everything again', async () => {
    const { vault, dataKey } = await quickVault();
    const next = await writeVault(vault, dataKey, utf8ToBytes('more secrets'));
    expect(await readVault(next, dataKey)).toEqual(utf8ToBytes('more secrets'));

    const [before, after] = [decodeVault(vault), decodeVault(next)];
    expect(after.kdf).toEqual(before.kdf);
    expect(after.key).toEqual(before.key);
    expect(after.contents.iv).not.toEqual(before.contents.iv);
  });

  test('needs the key of that vault, so it can never be locked for good', async () => {
    const { vault } = await quickVault();
    expect(await rejectionCode(writeVault(vault, randomBytes(32), CONTENTS))).toBe('vault-damaged');
  });

  test('refuses more than it could read back', async () => {
    const { vault, dataKey } = await quickVault();
    await expect(writeVault(vault, dataKey, new Uint8Array(2 ** 21))).rejects.toThrow(RangeError);
  });

  test('works for nothing, and for a lot', async () => {
    for (const contents of [new Uint8Array(), randomBytes(60_000)]) {
      const { vault, dataKey } = await quickVault(contents);
      expect(await readVault(vault, dataKey)).toEqual(contents);
    }
  });
});

test('the fixture matches its description', () => {
  expect(hexToBytes(golden.contents)).toEqual(utf8ToBytes('Kiwi vault, version 1'));
});

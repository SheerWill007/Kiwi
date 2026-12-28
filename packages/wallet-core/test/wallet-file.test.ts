import { argon2Sync, createDecipheriv } from 'node:crypto';

import { describe, expect, test } from 'vitest';

import { revealPhrase, unlockWallet, viewWallet } from '../src/index.ts';
import foundry from './vectors/foundry.json' with { type: 'json' };
import first from './vectors/wallet-v1.json' with { type: 'json' };
import second from './vectors/wallet-v2.json' with { type: 'json' };

const NO_SETTINGS = {};

describe.each([
  { version: 1, file: first, settings: NO_SETTINGS },
  { version: 2, file: second, settings: second.view.settings },
])('a backup from version $version', ({ version, file, settings }) => {
  test('still opens', async () => {
    const wallet = await unlockWallet(file.vault, file.password);
    // The files are from a time when a view had no numbers.
    const numbers = [0, 1, 2, null];
    const accounts = file.view.accounts.map((account, at) => ({ ...account, number: numbers[at] }));
    expect(await viewWallet(wallet)).toEqual({ ...file.view, accounts, settings });
    expect((await revealPhrase(file.vault, file.password)).join(' ')).toBe(
      foundry.accounts[0]?.phrase,
    );
  });

  test('can be read without Kiwi, using docs/vault-format.md', () => {
    expect(readWithoutKiwi(file)).toEqual({
      version,
      // BIP-39 turns these bytes into the words "test test ... junk".
      entropy: 'df9bf37e6fcdf9bf37e6fcdf9bf37e3c',
      backedUp: true,
      autoLockMinutes: 30,
      selected: foundry.address,
      accounts: [
        { kind: 'phrase', index: 0, name: 'Account 1', address: foundry.accounts[0]?.address },
        { kind: 'phrase', index: 1, name: 'Account 2', address: foundry.accounts[1]?.address },
        {
          kind: 'kiwi3',
          number: 2,
          name: 'Kiwi 3.0 account 2',
          address: foundry.kiwi3[1]?.address,
        },
        {
          kind: 'imported',
          privateKey: foundry.privateKey.slice(2),
          name: 'Savings',
          address: foundry.address,
        },
      ],
      ...(settings !== NO_SETTINGS && { settings }),
    });
  });
});

/** Follows docs/vault-format.md, with the cryptography of Node only. */
function readWithoutKiwi({ vault, password }: { vault: string; password: string }): unknown {
  const file = JSON.parse(vault) as Record<'key' | 'contents', { iv: string; data: string }> & {
    kdf: { memoryKiB: number; passes: number; parallelism: number; salt: string };
  };
  const { memoryKiB, passes, parallelism, salt } = file.kdf;
  const open = (key: Uint8Array, job: 'key' | 'contents') => {
    const bytes = Buffer.from(file[job].data, 'hex');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(file[job].iv, 'hex'));
    const settings = ['kiwi-vault', 1, job, 'argon2id', memoryKiB, passes, parallelism, salt];
    decipher.setAAD(Buffer.from(JSON.stringify(settings)));
    decipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([decipher.update(bytes.subarray(0, -16)), decipher.final()]);
  };
  const wrappingKey = argon2Sync('argon2id', {
    message: password.normalize('NFKC'),
    nonce: Buffer.from(salt, 'hex'),
    memory: memoryKiB,
    passes,
    parallelism,
    tagLength: 32,
  });
  return JSON.parse(open(open(wrappingKey, 'key'), 'contents').toString());
}

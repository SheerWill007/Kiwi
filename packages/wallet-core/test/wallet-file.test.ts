import { argon2Sync, createDecipheriv } from 'node:crypto';

import { expect, test } from 'vitest';

import { revealPhrase, unlockWallet, viewWallet } from '../src/index.ts';
import foundry from './vectors/foundry.json' with { type: 'json' };
import golden from './vectors/wallet-v1.json' with { type: 'json' };

const phrase = foundry.accounts[0]?.phrase;

test('a backup from the first version still opens', async () => {
  const wallet = await unlockWallet(golden.vault, golden.password);
  expect(await viewWallet(wallet)).toEqual(golden.view);
  expect((await revealPhrase(golden.vault, golden.password)).join(' ')).toBe(phrase);
});

test('a backup can be read without Kiwi, using docs/vault-format.md', () => {
  const file = JSON.parse(golden.vault) as Record<
    'key' | 'contents',
    { iv: string; data: string }
  > & {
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
    message: golden.password.normalize('NFKC'),
    nonce: Buffer.from(salt, 'hex'),
    memory: memoryKiB,
    passes,
    parallelism,
    tagLength: 32,
  });

  expect(JSON.parse(open(open(wrappingKey, 'key'), 'contents').toString())).toEqual({
    version: 1,
    // BIP-39 turns these bytes into the words "test test ... junk".
    entropy: 'df9bf37e6fcdf9bf37e6fcdf9bf37e3c',
    backedUp: true,
    autoLockMinutes: 30,
    selected: foundry.address,
    accounts: [
      { kind: 'phrase', index: 0, name: 'Account 1', address: foundry.accounts[0]?.address },
      { kind: 'phrase', index: 1, name: 'Account 2', address: foundry.accounts[1]?.address },
      { kind: 'kiwi3', number: 2, name: 'Kiwi 3.0 account 2', address: foundry.kiwi3[1]?.address },
      {
        kind: 'imported',
        privateKey: foundry.privateKey.slice(2),
        name: 'Savings',
        address: foundry.address,
      },
    ],
  });
});

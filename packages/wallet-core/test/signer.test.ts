import { inspect } from 'node:util';

import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { hashMessage, recoverAddress } from 'viem';
import { describe, expect, test } from 'vitest';

import { WalletError } from '../src/errors.ts';
import * as api from '../src/index.ts';
import { RecoveryPhrase } from '../src/recovery-phrase.ts';
import { parsePrivateKey, Signer } from '../src/signer.ts';
import { errorCode } from './errors.ts';
import foundry from './vectors/foundry.json' with { type: 'json' };

const KEY = foundry.privateKey;
const signer = new Signer(parsePrivateKey(KEY));

describe('private keys', () => {
  test.each([
    ['with 0x', KEY],
    ['without 0x', KEY.slice(2)],
    ['with capital letters and spaces', ` 0X${KEY.slice(2).toUpperCase()}\n`],
  ])('reads a key %s', (_, text) => {
    expect(new Signer(parsePrivateKey(text)).address).toBe(foundry.address);
  });

  const ORDER = 'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141';
  test.each([
    ['nothing', ''],
    ['a digit too few', KEY.slice(0, -1)],
    ['a digit too many', `${KEY}0`],
    ['other characters', `${KEY.slice(0, -1)}g`],
    ['zero', '0'.repeat(64)],
    ['the order of the curve', ORDER],
    ['a recovery phrase', 'legal winner thank year wave sausage worth useful legal winner'],
  ])('refuses %s', (_, text) => {
    expect(errorCode(() => parsePrivateKey(text))).toBe('private-key');
  });

  test('refuses bytes that are not a key', () => {
    expect(errorCode(() => new Signer(new Uint8Array(32)))).toBe('private-key');
    expect(errorCode(() => new Signer(new Uint8Array(31).fill(1)))).toBe('private-key');
    expect(errorCode(() => new Signer(hexToBytes(ORDER)))).toBe('private-key');
  });

  test('gives the address from the EIP-712 example', () => {
    const cow = new Signer(keccak_256(utf8ToBytes('cow')));
    expect(cow.address).toBe('0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826');
  });
});

describe('messages', () => {
  test.each(foundry.messages)('signs $message like Foundry', ({ message, signature }) => {
    expect(signer.signMessage(hexToBytes(message.slice(2)))).toBe(signature);
  });

  test('cannot be passed off as a transaction', async () => {
    // The bytes of a real transaction, signed as a message.
    const bytes = hexToBytes(
      'ec098504a817c800825208943535353535353535353535353535353535353535880de0b6b3a764000080018080',
    );
    const signature = signer.signMessage(bytes);
    const asMessage = await recoverAddress({ hash: hashMessage({ raw: bytes }), signature });
    const asTransaction = await recoverAddress({ hash: keccak_256(bytes), signature });
    expect(asMessage).toBe(signer.address);
    expect(asTransaction).not.toBe(signer.address);
  });
});

describe('what leaves the package', () => {
  test('nothing signs a bare hash', () => {
    expect(Object.getOwnPropertyNames(Signer.prototype).sort()).toEqual([
      'constructor',
      'signMessage',
      'signTransaction',
      'signTypedData',
      'wipe',
    ]);
    expect(Object.keys(api).sort()).toEqual([
      'MIN_PASSWORD_LENGTH',
      'RecoveryPhrase',
      'Signer',
      'WalletError',
      'changePassword',
      'createVault',
      'parsePrivateKey',
      'readVault',
      'unlockVault',
      'writeVault',
    ]);
  });

  test('printing or saving an object shows no secret', () => {
    const phrase = RecoveryPhrase.create();
    const account = phrase.signer(0);
    const secrets = [phrase.words().join(' '), ...phrase.words(), bytesToHex(phrase.entropy())];
    for (const object of [phrase, account, new Signer(parsePrivateKey(KEY))]) {
      const shown = [
        JSON.stringify(object),
        inspect(object, { showHidden: true, depth: 9 }),
        JSON.stringify(structuredClone(object)),
        JSON.stringify(Object.entries(Object.getOwnPropertyDescriptors(object))),
      ].join('\n');
      for (const secret of [...secrets, KEY.slice(2)]) expect(shown).not.toContain(secret);
    }
    expect(JSON.stringify(account)).toBe(JSON.stringify({ address: account.address }));
  });

  test('errors do not repeat what was typed, or keep the original error', () => {
    const typed = 'correct horse battery staple '.repeat(3).trim();
    const actions = [
      () => RecoveryPhrase.parse(typed),
      () => RecoveryPhrase.parse(`${'zoo '.repeat(11)}zoo`),
      () => parsePrivateKey(typed),
      () => parsePrivateKey(`${KEY}ff`),
    ];
    for (const action of actions) {
      let error: unknown;
      try {
        action();
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(WalletError);
      expect((error as WalletError).cause).toBeUndefined();
      expect(inspect(error)).not.toMatch(/horse|battery|zoo|4646/);
    }
  });

  test('a wiped signer cannot sign', () => {
    const wiped = new Signer(parsePrivateKey(KEY));
    wiped.wipe();
    expect(errorCode(() => wiped.signMessage(new Uint8Array()))).toBe('wiped');
  });

  test('a signer keeps its own copy of the key', () => {
    const key = parsePrivateKey(KEY);
    const kept = new Signer(key);
    key.fill(0);
    expect(kept.signMessage(new Uint8Array())).toBe(foundry.messages[0]?.signature);
  });
});

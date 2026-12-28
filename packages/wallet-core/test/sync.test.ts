import { createDecipheriv, hkdfSync } from 'node:crypto';

import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { mnemonicToEntropy } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { hashMessage, recoverAddress } from 'viem';
import { beforeAll, describe, expect, test, vi } from 'vitest';

import * as api from '../src/index.ts';
import type { OpenWallet } from '../src/index.ts';
import { Signer } from '../src/signer.ts';
import type { KdfSettings } from '../src/vault/kdf.ts';
import { rejectionCode } from './errors.ts';
import foundry from './vectors/foundry.json' with { type: 'json' };

vi.mock('../src/vault/kdf.ts', async (load) => ({
  ...(await load<object>()),
  deriveWrappingKey: (password: string, { salt }: KdfSettings) =>
    sha256(concatBytes(utf8ToBytes(password), salt)),
}));

const PASSWORD = 'a long enough password';
const PHRASE = foundry.accounts[0]?.phrase ?? '';
/** The bytes behind the phrase, turned into a key by Node's own cryptography. */
const derived = (purpose: string) =>
  new Uint8Array(hkdfSync('sha256', mnemonicToEntropy(PHRASE, wordlist), '', purpose, 32));

let phone: OpenWallet;
let laptop: OpenWallet;
let stranger: OpenWallet;
beforeAll(async () => {
  phone = await api.importPhrase(PASSWORD, PHRASE);
  laptop = await api.importPhrase('another long password', PHRASE);
  stranger = (await api.createWallet(PASSWORD)).wallet;
});

describe('the address for sync', () => {
  test('is the same on every device, and belongs to no account', async () => {
    const address = await api.syncAddress(phone);
    expect(await api.syncAddress(laptop)).toBe(address);
    expect(await api.syncAddress(stranger)).not.toBe(address);
    expect(address).toBe(new Signer(derived('kiwi-wallet/sync/identity/1')).address);
    const old = await api.previewKiwi3Accounts(phone, 1, 50);
    const known = [...foundry.accounts, ...old].map((account) => account.address);
    expect(known).not.toContain(address);
  });

  test('signs messages, and nothing else', async () => {
    const message = utf8ToBytes('api.example.org wants you to sign in');
    const signature = await api.signForSync(phone, message);
    const signer = await recoverAddress({ hash: hashMessage({ raw: message }), signature });
    expect(signer).toBe(await api.syncAddress(phone));
  });
});

describe('names and settings', () => {
  const TEXT = '{"names":["Savings 🥝"]}';

  test('can be read on another device with the same phrase, and nowhere else', async () => {
    const sealed = await api.sealForSync(phone, TEXT, 3);
    expect(await api.openFromSync(laptop, sealed, 3)).toBe(TEXT);
    expect(await rejectionCode(api.openFromSync(stranger, sealed, 3))).toBe('sync-unreadable');
    expect(sealed).not.toContain(bytesToHex(utf8ToBytes('Savings')));
    // The same text never looks the same twice.
    expect(await api.sealForSync(phone, TEXT, 3)).not.toBe(sealed);
  });

  test('follow the written format, so that nobody depends on Kiwi to read them', async () => {
    const bytes = hexToBytes(await api.sealForSync(phone, TEXT, 7));
    const key = derived('kiwi-wallet/sync/contents/1');
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    cipher.setAAD(utf8ToBytes('["kiwi-sync",1,7]'));
    cipher.setAuthTag(bytes.subarray(-16));
    const text = Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]);
    expect(text.toString('utf8')).toBe(TEXT);
  });

  test('cannot be passed off as another version, or changed', async () => {
    const sealed = await api.sealForSync(phone, TEXT, 3);
    const changed = sealed.slice(0, -1) + (sealed.endsWith('0') ? '1' : '0');
    for (const [text, version] of [
      [sealed, 4],
      [changed, 3],
      [sealed.slice(0, 40), 3],
      ['', 3],
      ['no hexadecimal', 3],
    ] as const) {
      expect(await rejectionCode(api.openFromSync(phone, text, version))).toBe('sync-unreadable');
    }
  });
});

test('a wallet without a recovery phrase has no such address', async () => {
  const wallet = await api.importPrivateKey(PASSWORD, foundry.privateKey);
  expect(await rejectionCode(api.syncAddress(wallet))).toBe('phrase-missing');
  expect(await rejectionCode(api.sealForSync(wallet, '{}', 1))).toBe('phrase-missing');
});

describe('names from another device', () => {
  const namesOf = async (wallet: OpenWallet) =>
    (await api.viewWallet(wallet)).accounts.map(({ name }) => name);
  const [first = '', second = ''] = foundry.accounts.map(({ address }) => address);

  test('can change places, although two accounts never have the same name', async () => {
    const two = await api.addAccount(phone);
    const swapped = await api.takeOverNames(two, { [first]: 'Account 2', [second]: 'Account 1' });
    expect(await namesOf(swapped)).toEqual(['Account 2', 'Account 1']);
  });

  test('come first, and an account that only exists here gives way', async () => {
    const imported = await api.addImportedAccount(phone, foundry.privateKey);
    const named = await api.renameAccount(imported, foundry.address, 'Savings');
    const taken = await api.takeOverNames(named, { [first]: 'savings' });
    expect(await namesOf(taken)).toEqual(['savings', 'Savings 2']);
  });

  test('stay short, and are ignored if they are no names', async () => {
    const two = await api.addAccount(phone);
    const long = 'x'.repeat(api.MAX_NAME_LENGTH);
    const same = await api.takeOverNames(two, { [first]: long, [second]: long });
    expect(await namesOf(same)).toEqual([long, `${'x'.repeat(28)} 2`]);
    const invisible = await api.takeOverNames(two, { [first]: 'Sav\u200bings', [second]: ' ' });
    expect(await namesOf(invisible)).toEqual(['Account 1', 'Account 2']);
  });
});

import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { accountPath, derivePrivateKey, HARDENED, kiwi3Path } from '../src/derivation.ts';
import { RecoveryPhrase } from '../src/recovery-phrase.ts';
import { errorCode } from './errors.ts';
import bip32 from './vectors/bip32.json' with { type: 'json' };
import bip39 from './vectors/bip39.json' with { type: 'json' };
import foundry from './vectors/foundry.json' with { type: 'json' };

const VALID = 'legal winner thank year wave sausage worth useful legal winner thank yellow';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('official BIP-39 vectors', () => {
  test.each(bip39.vectors)('$phrase', ({ entropy, phrase, seed, xprv }) => {
    expect(RecoveryPhrase.fromEntropy(hexToBytes(entropy)).words().join(' ')).toBe(phrase);
    expect(bytesToHex(RecoveryPhrase.parse(phrase).entropy())).toBe(entropy);

    // The vectors use this passphrase. Kiwi has no passphrases, so this part checks the library.
    expect(bytesToHex(mnemonicToSeedSync(phrase, 'TREZOR'))).toBe(seed);
    expect(derivePrivateKey(hexToBytes(seed), [])).toEqual(HDKey.fromExtendedKey(xprv).privateKey);
  });
});

describe('official BIP-32 vectors', () => {
  const steps = (path: string) =>
    path
      .split('/')
      .slice(1)
      .map((step) => Number.parseInt(step, 10) + (step.endsWith("'") ? HARDENED : 0));

  test.each(bip32.vectors.flatMap(({ seed, keys }) => keys.map((key) => ({ seed, ...key }))))(
    '$path from $seed',
    ({ seed, path, xprv }) => {
      expect(derivePrivateKey(hexToBytes(seed), steps(path))).toEqual(
        HDKey.fromExtendedKey(xprv).privateKey,
      );
    },
  );
});

describe('BIP-44 accounts, compared with Foundry', () => {
  test.each(foundry.accounts)('account $index', ({ phrase, index, address, privateKey }) => {
    expect(RecoveryPhrase.parse(phrase).signer(accountPath(index)).address).toBe(address);
    const key = RecoveryPhrase.parse(phrase).privateKey(accountPath(index));
    expect(`0x${bytesToHex(key)}`).toBe(privateKey);
  });

  test.each([-1, 0.5, 2 ** 31, Number.NaN, Number.POSITIVE_INFINITY])(
    'refuses number %s',
    (index) => {
      expect(errorCode(() => accountPath(index))).toBe('account-index');
      expect(errorCode(() => kiwi3Path(index))).toBe('account-index');
    },
  );
});

describe('Kiwi 3.0 accounts, compared with Foundry', () => {
  test.each(foundry.kiwi3)('number $number', ({ phrase, number, address }) => {
    expect(RecoveryPhrase.parse(phrase).signer(kiwi3Path(number)).address).toBe(address);
  });

  test('start at number 1', () => {
    expect(errorCode(() => kiwi3Path(0))).toBe('account-index');
  });
});

describe('a new phrase', () => {
  test('has 12 words, or 24 if asked', () => {
    expect(RecoveryPhrase.create().words()).toHaveLength(12);
    expect(RecoveryPhrase.create(24).words()).toHaveLength(24);
  });

  test('is different every time', () => {
    const phrases = Array.from({ length: 50 }, () => RecoveryPhrase.create().words().join(' '));
    expect(new Set(phrases).size).toBe(50);
  });

  test.each([
    [12, 16],
    [24, 32],
  ] as const)('of %i words comes from %i bytes of platform randomness', (wordCount, length) => {
    const fixed = Uint8Array.from({ length }, (_, index) => index + 1);
    const random = vi.spyOn(crypto, 'getRandomValues').mockImplementation((array) => {
      (array as Uint8Array).set(fixed);
      return array;
    });
    const phrase = RecoveryPhrase.create(wordCount);
    expect(random).toHaveBeenCalledOnce();
    expect(phrase.words()).toEqual(RecoveryPhrase.fromEntropy(fixed).words());
  });

  test.each([16, 20, 24, 28, 32])('survives storage, from %i bytes', (length) => {
    const entropy = crypto.getRandomValues(new Uint8Array(length));
    const words = RecoveryPhrase.fromEntropy(entropy).words();
    expect(words).toHaveLength((length * 3) / 4);
    expect(RecoveryPhrase.parse(words.join(' ')).entropy()).toEqual(entropy);
  });
});

describe('reading what the user typed', () => {
  test.each([
    ['capital letters', VALID.toUpperCase()],
    ['extra spaces and lines', `\n  ${VALID.replaceAll(' ', ' \t\n ')}  `],
    ['spaces copied from a web page', VALID.replaceAll(' ', '\u00a0')],
  ])('accepts %s', (_, text) => {
    expect(RecoveryPhrase.parse(text).words().join(' ')).toBe(VALID);
  });

  test.each([
    ['nothing', '', 'phrase-length'],
    ['too few words', VALID.split(' ').slice(1).join(' '), 'phrase-length'],
    ['too many words', `${VALID} zoo`, 'phrase-length'],
    ['a word that is not in the list', VALID.replace('sausage', 'sausages'), 'phrase-word'],
    ['another valid word', VALID.replace('yellow', 'zoo'), 'phrase-checksum'],
    ['two swapped words', VALID.replace('winner thank', 'thank winner'), 'phrase-checksum'],
    ['another language', 'ábaco '.repeat(12), 'phrase-word'],
  ])('refuses %s', (_, text, code) => {
    expect(errorCode(() => RecoveryPhrase.parse(text))).toBe(code);
  });

  test('says which word is wrong, without repeating it', () => {
    const parse = () => RecoveryPhrase.parse(VALID.replace('sausage', 'mysecretword'));
    expect(parse).toThrow('Word 6 is not a recovery phrase word.');
  });

  test.each([0, 15, 17, 33])('refuses %i stored bytes', (length) => {
    expect(errorCode(() => RecoveryPhrase.fromEntropy(new Uint8Array(length)))).toBe(
      'phrase-length',
    );
  });
});

test('a wiped phrase cannot be used', () => {
  // Zeros are a valid phrase that everyone knows, so using a wiped one must fail.
  const phrase = RecoveryPhrase.parse(VALID);
  phrase.wipe();
  expect(errorCode(() => phrase.words())).toBe('wiped');
  expect(errorCode(() => phrase.entropy())).toBe('wiped');
  expect(errorCode(() => phrase.signer(accountPath(0)))).toBe('wiped');
});

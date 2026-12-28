import type { Address } from '@kiwi-wallet/shared-types';
import { describe, expect, test } from 'vitest';

import { checkRecipient, compareRecipient } from '../src/recipient.ts';

const ALICE = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';

describe('the address of a recipient', () => {
  test('is accepted with a checksum, or without any capital letters', () => {
    expect(checkRecipient(` ${ALICE} `)).toBe(ALICE);
    expect(checkRecipient(ALICE.toLowerCase())).toBe(ALICE);
  });

  test.each([
    ['one wrong capital letter', ALICE.replace('F6', 'f6'), /typing mistake/],
    ['two digits in the wrong order', ALICE.replace('39', '93'), /typing mistake/],
    ['a digit too few', ALICE.slice(0, -1), /not an address/],
    ['a digit too many', `${ALICE}0`, /not an address/],
    ['no 0x', ALICE.slice(2), /not an address/],
    ['a name', 'alice.eth', /can’t look up names/],
    ['nothing', '', /not an address/],
    ['the zero address', `0x${'0'.repeat(40)}`, /Nobody has the key/],
    ['a private key', `0x${'46'.repeat(32)}`, /not an address/],
  ])('is refused with %s', (_, text, message) => {
    expect(() => checkRecipient(text)).toThrow(message);
  });
});

describe('a recipient', () => {
  const known = { people: [ALICE], tokens: [USDC] } as const;
  const kinds = (address: string) =>
    compareRecipient(address as Address, known).map(({ kind }) => kind);

  test('that the user knows needs no caution', () => {
    expect(kinds(ALICE)).toEqual([]);
  });

  test('that is new is called new', () => {
    expect(kinds('0x70997970C51812dc3A010C7d01b50e0d17dc79C8')).toEqual(['first-time']);
  });

  test('that is the contract of a token is dangerous', () => {
    expect(compareRecipient(USDC, known)).toEqual([{ kind: 'token-contract', isDangerous: true }]);
  });

  test('that nobody has the key to is dangerous', () => {
    expect(kinds('0x000000000000000000000000000000000000dEaD')).toEqual(['burn']);
  });

  // The same first and last digits as a known address, and something else in between.
  test.each([
    ['of a person', '0xf39F000000000000000000000000000000002266', ALICE],
    [
      'of a person, with only three digits at each end',
      '0xf39000000000000000000000000000000000f266',
      ALICE,
    ],
    ['of a token', '0xA0b8000000000000000000000000000000000B48', USDC],
  ])('that looks like the one %s is dangerous', (_, address, of) => {
    expect(compareRecipient(address as Address, known)).toEqual([
      { kind: 'lookalike', isDangerous: true, of },
    ]);
  });

  test('that is only alike at one end is not', () => {
    expect(kinds('0xf39F000000000000000000000000000000000000')).toEqual(['first-time']);
    expect(kinds('0x0000000000000000000000000000000000b92266')).toEqual(['first-time']);
  });
});

import type {
  FeeMarketTransaction,
  LegacyTransaction,
  Transaction,
} from '@kiwi-wallet/shared-types';
import { hexToBytes } from '@noble/hashes/utils.js';
import { type Hex, recoverTransactionAddress, type TransactionSerialized } from 'viem';
import { describe, expect, test } from 'vitest';

import { parsePrivateKey, Signer } from '../src/signer.ts';
import { encodeTransaction, parseTransaction } from '../src/transaction.ts';
import { errorCode } from './errors.ts';
import eip1559 from './vectors/eip1559.json' with { type: 'json' };
import foundry from './vectors/foundry.json' with { type: 'json' };

const signer = new Signer(parsePrivateKey(foundry.privateKey));

const shared = {
  chainId: 1,
  from: signer.address,
  to: '0x3535353535353535353535353535353535353535',
  nonce: 9,
  gas: 21_000n,
  value: 10n ** 18n,
  data: '0x',
} as const;
const LEGACY: LegacyTransaction = { ...shared, type: 'legacy', gasPrice: 20_000_000_000n };
const TRANSFER: FeeMarketTransaction = {
  ...shared,
  type: 'eip1559',
  maxFeePerGas: 30_000_000_000n,
  maxPriorityFeePerGas: 1_000_000_000n,
};

/** A transaction with changes that TypeScript would not allow. */
const altered = (changes: object, original: Transaction = TRANSFER) => ({
  ...original,
  ...changes,
});

/** Fixtures store large numbers as text, because JSON cannot hold them exactly. */
function fromJson(stored: Record<string, unknown>): Transaction {
  const amounts = ['gas', 'value', 'gasPrice', 'maxFeePerGas', 'maxPriorityFeePerGas'];
  return Object.fromEntries(
    Object.entries(stored).map(([name, value]) => [
      name,
      amounts.includes(name) ? BigInt(value as string) : value,
    ]),
  ) as unknown as Transaction;
}

describe('known signatures', () => {
  test('the example from EIP-155', () => {
    expect(encodeTransaction(parseTransaction(LEGACY))).toEqual(
      hexToBytes(
        'ec098504a817c800825208943535353535353535353535353535353535353535880de0b6b3a764000080018080',
      ),
    );
    expect(signer.signTransaction(LEGACY, 1).raw).toBe(
      '0xf86c098504a817c800825208943535353535353535353535353535353535353535880de0b6b3a76400008025' +
        'a028ef61340bd939bc2195fe537567866003e1a15d3c71ff63e1590620aa636276' +
        'a067cbe9d8997f761aecb703304b3800ccf555c9f3dc64214b297fb1966a3b6d83',
    );
  });

  test.each(eip1559.vectors)('EIP-1559 with nonce $nonce, from ethereumjs', (vector) => {
    const account = new Signer(parsePrivateKey(vector.privateKey));
    const transaction: Transaction = {
      type: 'eip1559',
      chainId: 4,
      from: account.address,
      to: vector.to as Hex,
      nonce: vector.nonce,
      gas: BigInt(vector.gasLimit),
      value: BigInt(vector.value),
      data: '0x',
      maxFeePerGas: BigInt(vector.maxFeePerGas),
      maxPriorityFeePerGas: BigInt(vector.maxPriorityFeePerGas),
    };
    // The vector wraps the transaction in one more layer, which starts with b8 and a length.
    expect(vector.signedTransactionRLP.slice(0, 4)).toBe('0xb8');
    const expected = `0x${vector.signedTransactionRLP.slice(6)}`;
    expect(account.signTransaction(transaction, 4).raw).toBe(expected);
  });

  test.each(foundry.transactions)(
    '$label on chain $transaction.chainId, compared with Foundry',
    async ({ transaction, raw, hash }) => {
      const signed = signer.signTransaction(fromJson(transaction), transaction.chainId);
      expect(signed).toEqual({ raw, hash });
      expect(
        await recoverTransactionAddress({
          serializedTransaction: signed.raw as TransactionSerialized,
        }),
      ).toBe(signer.address);
    },
  );
});

describe('the last check before signing', () => {
  test('refuses another network', () => {
    expect(errorCode(() => signer.signTransaction(TRANSFER, 137))).toBe('wrong-chain');
    expect(errorCode(() => signer.signTransaction(LEGACY, 137))).toBe('wrong-chain');
  });

  test('refuses another sender', () => {
    const other = altered({ from: TRANSFER.to });
    expect(errorCode(() => signer.signTransaction(other, 1))).toBe('wrong-sender');
  });

  test('accepts the sender without a checksum', () => {
    const lowercase = altered({ from: signer.address.toLowerCase() });
    expect(signer.signTransaction(lowercase, 1)).toEqual(signer.signTransaction(TRANSFER, 1));
  });

  test('signs what it checked, even if the object changes between two reads', () => {
    let reads = 0;
    const shifty = Object.defineProperty({ ...TRANSFER }, 'value', {
      enumerable: true,
      get: () => (reads++ === 0 ? 1n : 10n ** 24n),
    });
    expect(signer.signTransaction(shifty, 1)).toEqual(
      signer.signTransaction(altered({ value: 1n }), 1),
    );
  });

  test('returns a copy that cannot be changed', () => {
    expect(parseTransaction(TRANSFER)).not.toBe(TRANSFER);
    expect(Object.isFrozen(parseTransaction(TRANSFER))).toBe(true);
  });
});

describe('what cannot be signed', () => {
  test.each([
    ['an EIP-7702 delegation', { authorizationList: [] }],
    ['blobs', { blobs: [] }],
    ['an access list', { accessList: [] }],
    ['a second kind of fee', { gasPrice: 1n }],
    ['a signature', { r: '0x01', s: '0x01', v: 27n }],
    ['a field that every object has', { constructor: 1 }],
    ['another spelling of a field', { gasLimit: 21_000n }],
  ])('refuses %s', (_, extra) => {
    expect(errorCode(() => parseTransaction(altered(extra)))).toBe('transaction');
  });

  test.each(['eip2930', 'eip4844', 'eip7702', 'EIP1559', '', undefined, null, 2])(
    'refuses type %s',
    (type) => {
      expect(errorCode(() => parseTransaction(altered({ type })))).toBe('transaction');
    },
  );

  test.each([TRANSFER, LEGACY])('needs every field of $type', (transaction) => {
    for (const name of Object.keys(transaction)) {
      const incomplete = Object.fromEntries(
        Object.entries(transaction).filter(([key]) => key !== name),
      ) as unknown as Transaction;
      expect(
        errorCode(() => parseTransaction(incomplete)),
        name,
      ).toBe('transaction');
      expect(errorCode(() => parseTransaction(altered({ [name]: undefined }, transaction)))).toBe(
        'transaction',
      );
    }
  });

  test.each([
    ['chainId', [0, -1, 1.5, '1', 1n, 2 ** 53, 4_503_599_627_370_478, null]],
    ['nonce', [-1, 0.5, '0', 0n, 2 ** 53]],
    ['gas', [0n, -1n, 21_000, '21000', 2n ** 64n]],
    ['value', [-1n, 1, '1', 2n ** 256n, null]],
    ['maxFeePerGas', [-1n, 1, 2n ** 256n]],
    ['maxPriorityFeePerGas', [-1n, 1, TRANSFER.maxFeePerGas + 1n]],
    ['data', ['', '0', '0x0', '0xzz', 'hello', null, new Uint8Array(2)]],
    ['from', ['', '0x', null, 'vitalik.eth']],
    ['to', ['', '0x', `${TRANSFER.to ?? ''}00`, 'vitalik.eth', 0]],
  ])('refuses wrong values for %s', (name, values) => {
    for (const value of values) {
      expect(
        errorCode(() => parseTransaction(altered({ [name]: value }))),
        String(value),
      ).toBe('transaction');
    }
  });

  test('refuses a missing recipient, unless it creates a contract', () => {
    expect(errorCode(() => parseTransaction(altered({ to: null })))).toBe('transaction');
    expect(parseTransaction(altered({ to: null, data: '0x6001' })).to).toBeNull();
  });
});

describe('address checksums', () => {
  // The examples from EIP-55.
  const EXAMPLES = [
    '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed',
    '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359',
    '0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB',
    '0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb',
    '0x52908400098527886E0F7030069857D2E4169EE7',
    '0x8617E340B3D01FA5F11F306F4090FD50E238070D',
    '0xde709f2102306220921060314715629080e2fb77',
    '0x27b1fdb04752bbc536007a920d24acb045561c26',
  ];

  test.each(EXAMPLES)('accepts %s, and adds the checksum if it is missing', (address) => {
    expect(parseTransaction(altered({ to: address })).to).toBe(address);
    expect(parseTransaction(altered({ to: address.toLowerCase() })).to).toBe(address);
  });

  test.each(EXAMPLES.slice(0, 4))('refuses %s with one letter in the wrong case', (address) => {
    const letter = address.slice(2).search(/[a-f]/) + 2;
    const typo =
      address.slice(0, letter) + address.charAt(letter).toUpperCase() + address.slice(letter + 1);
    expect(errorCode(() => parseTransaction(altered({ to: typo })))).toBe('transaction');
  });
});

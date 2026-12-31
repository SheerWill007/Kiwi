import type { Address, Hex, Transaction } from '@kiwi-wallet/shared-types';
import {
  decodeFunctionData,
  erc1155Abi,
  erc20Abi,
  erc721Abi,
  getAddress,
  getContractAddress,
  isAddress,
  zeroAddress,
} from 'viem';

import type { Sent } from './activity.ts';
import { TransferError } from './errors.ts';

// What websites ask for is much more than transfers. This file reads such a request, and says in how far it is one of
// the few things that Kiwi can explain. effects.ts finds out what it would really do.

/** What a website wants the user to send. Kiwi decides everything else itself: the number, the fee and the network. */
export interface Call {
  readonly from: Address;
  /** `null` makes a new contract. */
  readonly to: Address | null;
  readonly value: bigint;
  readonly data: Hex;
  /** The website may know that more gas is needed than it seems. */
  readonly leastGas: bigint;
  /** The network that the website has in mind, if it says so. */
  readonly chainId: number | null;
}

const KNOWN_FIELDS = new Set([
  'accessList',
  'chainId',
  'data',
  'from',
  'gas',
  'gasLimit',
  'gasPrice',
  'input',
  'maxFeePerGas',
  'maxPriorityFeePerGas',
  'nonce',
  'to',
  'type',
  'value',
]);
/** The usual kinds of transactions. Type 3 carries blobs, and type 4 hands the account over to a contract (EIP-7702). */
const KNOWN_TYPES: ReadonlySet<unknown> = new Set([undefined, null, '0x0', '0x1', '0x2']);

const refuse = (message: string) => new TransferError('request', message);

/** Reads what a website sends with `eth_sendTransaction`. Anything unknown could mean something, so it is refused. */
export function readCall(input: unknown): Call {
  if (typeof input !== 'object' || input === null) throw refuse('This is no transaction.');
  const fields = input as Record<string, unknown>;
  if ('authorizationList' in fields || fields['type'] === '0x4') {
    throw refuse('Kiwi never lets a website take over an account (EIP-7702).');
  }
  const { from, to, value, data, input: other, gas, gasLimit, chainId, type } = fields;
  if (!KNOWN_TYPES.has(type) || !Object.keys(fields).every((name) => KNOWN_FIELDS.has(name))) {
    throw refuse('Kiwi does not know this kind of transaction.');
  }
  // Two names for the same thing. If they differ, nobody can say which one counts.
  if (isGiven(data) && isGiven(other) && data !== other) {
    throw refuse('This transaction contradicts itself.');
  }
  const bytes = readData(isGiven(data) ? data : other);
  // Some websites leave out the recipient by mistake. Without code, the money would be gone.
  if (!isGiven(to) && bytes === '0x') throw refuse('This transaction has no recipient.');
  return {
    from: readAddress(from),
    to: isGiven(to) ? readAddress(to) : null,
    value: readAmount(value),
    data: bytes,
    leastGas: readAmount(gas ?? gasLimit),
    chainId: isGiven(chainId) ? Number(readAmount(chainId)) : null,
  };
}

const isGiven = (value: unknown) => value !== undefined && value !== null;

function readAddress(value: unknown): Address {
  const text = typeof value === 'string' ? value : '';
  // Small and capital letters together are a checksum. If it does not fit, the website may have meant another address.
  const hasChecksum = /[a-f]/.test(text) && /[A-F]/.test(text);
  if (!isAddress(text, { strict: hasChecksum })) {
    throw refuse('This transaction has an address that cannot be right.');
  }
  return getAddress(text);
}

function readAmount(value: unknown): bigint {
  // Some websites leave out the digits of zero.
  if (!isGiven(value) || value === '0x') return 0n;
  if (Number.isSafeInteger(value) && (value as number) >= 0) return BigInt(value as number);
  if (typeof value !== 'string' || !/^0x[0-9a-f]{1,64}$/i.test(value)) {
    throw refuse('This transaction has a number that cannot be right.');
  }
  return BigInt(value);
}

function readData(value: unknown): Hex {
  if (!isGiven(value)) return '0x';
  if (typeof value !== 'string' || !/^0x(?:[0-9a-f]{2})*$/i.test(value)) {
    throw refuse('This transaction has data that cannot be right.');
  }
  return value.toLowerCase() as Hex;
}

/** What a transaction says it does. A contract can do something else, so this never stands alone on a screen. */
export type Meaning =
  /** `null` stands for the currency of the network. */
  | {
      readonly kind: 'transfer';
      readonly recipient: Address;
      readonly token: Address | null;
      readonly amount: bigint;
    }
  /** Somebody may spend a token later. An amount of zero takes that back. */
  | {
      readonly kind: 'approve';
      readonly spender: Address;
      readonly token: Address;
      readonly amount: bigint;
    }
  /** Somebody may move everything in a collection, now and later, or no longer. */
  | {
      readonly kind: 'approve-all';
      readonly spender: Address;
      readonly token: Address;
      readonly isAllowed: boolean;
    }
  /** Nobody may move a certain NFT for the user any longer. */
  | { readonly kind: 'release-item'; readonly contract: Address; readonly id: bigint }
  /** An NFT changes hands. Only its owner, or somebody whom the owner has allowed that, can make it move. */
  | {
      readonly kind: 'transfer-item';
      readonly owner: Address;
      readonly recipient: Address;
      readonly contract: Address;
      readonly id: bigint;
      readonly amount: bigint;
    }
  /** Makes a new contract. */
  | { readonly kind: 'create' }
  /** Something that Kiwi cannot read. */
  | { readonly kind: 'call'; readonly contract: Address };

const ITEMS = [...erc721Abi, ...erc1155Abi] as const;
const ABI = [
  ...erc20Abi,
  {
    type: 'function',
    name: 'increaseAllowance',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'spender', type: 'address' },
      { name: 'more', type: 'uint256' },
    ],
    outputs: [{ type: 'bool' }],
  },
  {
    type: 'function',
    name: 'setApprovalForAll',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'operator', type: 'address' },
      { name: 'isApproved', type: 'bool' },
    ],
    outputs: [],
  },
] as const;

type Content = Pick<Transaction, 'to' | 'value' | 'data'>;

export function meaningOf({ to, value, data }: Content): Meaning {
  if (to === null) return { kind: 'create' };
  if (data === '0x') return { kind: 'transfer', recipient: to, token: null, amount: value };
  const unknown: Meaning = { kind: 'call', contract: to };
  // None of the others takes money along. If there is some, this is something else.
  if (value !== 0n) return unknown;
  try {
    const { functionName, args } = decodeFunctionData({ abi: ABI, data });
    switch (functionName) {
      case 'transfer':
        return { kind: 'transfer', recipient: args[0], token: to, amount: args[1] };
      case 'approve':
        // Tokens have no use for this, because nobody can spend anything as nobody.
        if (args[0] === zeroAddress) return { kind: 'release-item', contract: to, id: args[1] };
        return { kind: 'approve', spender: args[0], token: to, amount: args[1] };
      case 'increaseAllowance':
        return { kind: 'approve', spender: args[0], token: to, amount: args[1] };
      case 'setApprovalForAll':
        return { kind: 'approve-all', spender: args[0], token: to, isAllowed: args[1] };
      default:
        return unknown;
    }
  } catch {
    return meaningForItems(to, data) ?? unknown;
  }
}

/** The way to move an NFT that both kinds have. If something is said to the recipient as well, nobody knows what. */
function meaningForItems(contract: Address, data: Hex): Meaning | undefined {
  try {
    const { functionName, args } = decodeFunctionData({ abi: ITEMS, data });
    if (functionName !== 'safeTransferFrom') return undefined;
    const [owner, recipient, id, ...rest] = args;
    const [amount, words] = rest.length === 2 ? rest : [1n, rest[0] ?? '0x'];
    if (words !== '0x') return undefined;
    return { kind: 'transfer-item', owner, recipient, contract, id, amount };
  } catch {
    return undefined;
  }
}

/** A transaction in the words of the activity, which are the same for everything that Kiwi has sent. */
export type Described = Pick<Sent, 'kind' | 'recipient'> & {
  /** `null` for the currency of the network. */
  readonly token: Address | null;
  readonly amount: bigint;
  /** The NFT that is sent, or that nobody may move any longer. */
  readonly item?: { readonly contract: Address; readonly id: bigint; readonly amount: bigint };
  /** The collection that a permission is for. */
  readonly collection?: Address;
};

/** What a transaction does, read from the transaction itself, so that the screen shows what gets signed. */
export function describeTransaction(transaction: Transaction): Described {
  const { from, nonce, value } = transaction;
  const meaning = meaningOf(transaction);
  switch (meaning.kind) {
    case 'transfer': {
      const { recipient, token, amount } = meaning;
      const isNothing = recipient === from && amount === 0n && token === null;
      return { kind: isNothing ? 'cancel' : 'send', recipient, token, amount };
    }
    case 'approve': {
      const { spender: recipient, token, amount } = meaning;
      return { kind: amount === 0n ? 'revoke' : 'approve', recipient, token, amount };
    }
    case 'create': {
      const recipient = getContractAddress({ from, nonce: BigInt(nonce) });
      return { kind: 'create', recipient, token: null, amount: value };
    }
    case 'transfer-item': {
      const { owner, recipient, contract, id, amount } = meaning;
      // Somebody else's item, which this account may move.
      if (owner !== from) return { kind: 'call', recipient: contract, token: null, amount: value };
      const item = { contract, id, amount };
      return { kind: 'send-item', recipient, token: null, amount: value, item };
    }
    case 'approve-all': {
      const { spender: recipient, token: collection, isAllowed } = meaning;
      const kind = isAllowed ? 'approve' : 'revoke';
      return { kind, recipient, token: null, amount: value, collection };
    }
    case 'release-item': {
      const item = { contract: meaning.contract, id: meaning.id, amount: 1n };
      return { kind: 'revoke', recipient: zeroAddress, token: null, amount: value, item };
    }
    case 'call':
      return { kind: 'call', recipient: meaning.contract, token: null, amount: value };
  }
}

import type { Address } from '@kiwi-wallet/shared-types';
import { getAddress, isAddress } from 'viem';

import type { Ask } from './connections.ts';
import { TransferError } from './errors.ts';
import { readBytes, readNumber, readQuantity } from './read.ts';

/** Something the user should know before they approve. The dangerous ones need an extra confirmation. */
export type Caution =
  /** The recipient is the contract of a token. Tokens sent there are lost. */
  | { readonly kind: 'token-contract'; readonly isDangerous: true }
  /** The recipient looks like an address the user knows, but is another one. */
  | { readonly kind: 'lookalike'; readonly isDangerous: true; readonly of: Address }
  /** Nobody has the key to the recipient. */
  | { readonly kind: 'burn'; readonly isDangerous: true }
  /** The recipient is a program, and not every program can give money back. */
  | { readonly kind: 'contract'; readonly isDangerous: false }
  /** Nobody has used the recipient on this network yet, so it may be the wrong network. */
  | { readonly kind: 'unused'; readonly isDangerous: false }
  | { readonly kind: 'first-time'; readonly isDangerous: false }
  /** The recipient would get less than was sent. Some tokens keep a part for themselves. */
  | { readonly kind: 'less'; readonly isDangerous: false; readonly received: string }
  /** The token is not on Kiwi's list, and has the name of one that is. */
  | { readonly kind: 'imitation'; readonly isDangerous: true; readonly of: string }
  | { readonly kind: 'unverified'; readonly isDangerous: false }
  /** The fee is higher than the amount. */
  | { readonly kind: 'high-fee'; readonly isDangerous: false }
  /** Far more than usual on this network. The server may be lying about it. */
  | { readonly kind: 'unusual-fee'; readonly isDangerous: true }
  /** The contract does far more than a transfer needs, and the user would pay for that. */
  | { readonly kind: 'much-work'; readonly isDangerous: boolean };

const ZERO = '0x0000000000000000000000000000000000000000';
const BURNS: readonly string[] = [
  '0x000000000000000000000000000000000000dEaD',
  '0x00000000000000000000000000000000DeaDBeef',
  '0x0000000000000000000000000000000000000001',
];

/** Checks the address of a recipient and returns it with its checksum. */
export function checkRecipient(input: string): Address {
  const text = input.trim();
  const invalid = (message: string) => new TransferError('recipient', message);
  if (/\.[a-z]+$/i.test(text)) {
    throw invalid('Kiwi can’t look up names yet. Use the address, which starts with 0x.');
  }
  if (!isAddress(text, { strict: false })) {
    throw invalid('This is not an address. It starts with 0x and has 42 characters.');
  }
  // Capital letters are a checksum. If they do not fit, somebody mistyped the address.
  if (!isAddress(text)) throw invalid('There is a typing mistake in this address. Copy it again.');
  if (text === ZERO) throw invalid('Nobody has the key to this address. The money would be lost.');
  return getAddress(text);
}

interface Known {
  /** The user's own accounts, and everybody they have sent something to. */
  readonly people: readonly Address[];
  /** The contracts of all tokens in the list. */
  readonly tokens: readonly Address[];
}

/** What can be said about a recipient without asking anybody. */
export function compareRecipient(recipient: Address, { people, tokens }: Known): Caution[] {
  if (tokens.includes(recipient)) return [{ kind: 'token-contract', isDangerous: true }];
  if (BURNS.includes(recipient)) return [{ kind: 'burn', isDangerous: true }];
  if (people.includes(recipient)) return [];
  const original = [...people, ...tokens].find((known) => looksLike(recipient, known));
  return original
    ? [{ kind: 'lookalike', isDangerous: true, of: original }]
    : [{ kind: 'first-time', isDangerous: false }];
}

/**
 * Whether two different addresses start and end alike. People compare only the ends, so attackers make addresses
 * that match there, and send something from them in the hope that they get copied.
 */
function looksLike(one: string, other: string): boolean {
  const [a, b] = [one.toLowerCase(), other.toLowerCase()];
  return a !== b && a.slice(0, 5) === b.slice(0, 5) && a.slice(-3) === b.slice(-3);
}

/** Whether there is a program at an address, and not somebody with a key. */
export async function isContract(ask: Ask, address: Address): Promise<boolean> {
  const code = await ask('eth_getCode', [address, 'latest'], readBytes);
  // An ordinary account that borrows the code of a contract (EIP-7702) still belongs to somebody with a key.
  return code !== '0x' && !code.toLowerCase().startsWith('0xef0100');
}

/** What the network knows about a recipient. */
export async function inspectRecipient(ask: Ask, recipient: Address): Promise<Caution[]> {
  const [isProgram, nonce, balance] = await Promise.all([
    isContract(ask, recipient),
    ask('eth_getTransactionCount', [recipient, 'latest'], readNumber),
    ask('eth_getBalance', [recipient, 'latest'], readQuantity),
  ]);
  if (isProgram) return [{ kind: 'contract', isDangerous: false }];
  return nonce === 0 && balance === 0n ? [{ kind: 'unused', isDangerous: false }] : [];
}

import type { Address, Transaction } from '@kiwi-wallet/shared-types';
import { encodeFunctionData, erc20Abi, serializeTransaction } from 'viem';

import { formatAmount, parseAmount } from './amounts.ts';
import { type Call, describeTransaction } from './calls.ts';
import type { Ask } from './connections.ts';
import { Reverted, TransferError } from './errors.ts';
import {
  currentGasPrice,
  dataFee,
  type GasPrice,
  highestPrice,
  operatorFee,
  usualPrice,
} from './fees.ts';
import { readNumber, readQuantity } from './read.ts';
import { checkRecipient } from './recipient.ts';
import { simulate, wouldFail } from './simulation.ts';
import { getBalances, type Token } from './tokens.ts';

/** What the user typed. */
export interface Wish {
  readonly from: Address;
  readonly to: string;
  /** `null` for the currency of the network. */
  readonly token: Token | null;
  /** A decimal number, or `ALL`. */
  readonly amount: string;
}

export const ALL = 'all';

export interface Priced {
  /** Exactly what gets signed. */
  readonly transaction: Transaction;
  /** What it will probably cost. */
  readonly fee: bigint;
  /** The most that has to be there for the fee. Usually, much less is paid. */
  readonly highestFee: bigint;
}

export interface Prepared extends Priced {
  /** What the recipient would get, if the network can tell. */
  readonly received: bigint | null;
}

/** The network a transfer is for. */
export interface Place {
  readonly chainId: number;
  readonly symbol: string;
}

const NATIVE_DECIMALS = 18;

/**
 * Turns a wish into a transaction that is ready to sign, or says why it cannot work. `nextNonce` is the lowest
 * number that Kiwi has not used yet, because a server may not know about everything that is still pending.
 */
export async function prepareTransfer(
  ask: Ask,
  { chainId, symbol }: Place,
  { from, to, token, amount: typed }: Wish,
  nextNonce: number,
): Promise<Prepared> {
  const recipient = checkRecipient(to);
  const unit = token ?? { symbol, decimals: NATIVE_DECIMALS };
  const wanted = typed === ALL ? undefined : parseAmount(typed, unit.decimals);
  const [balances, price, count] = await Promise.all([
    getBalances(ask, from, token ? [token.address] : []),
    currentGasPrice(ask),
    ask('eth_getTransactionCount', [from, 'pending'], readNumber),
  ]);

  const owned = token ? balances.tokens[0] : balances.native;
  if (owned === null || owned === undefined) {
    throw new TransferError('token', `Kiwi can’t read how much ${unit.symbol} you have.`);
  }
  if (owned === 0n || (wanted !== undefined && wanted > owned)) {
    const has = `${formatAmount(owned, unit.decimals)} ${unit.symbol}`;
    throw new TransferError('not-enough', `You have ${has} on this network.`);
  }

  const place = { chainId, from, nonce: Math.max(count, nextNonce) };
  const draft = (amount: bigint, gas: bigint) =>
    withPrice({ ...place, gas, ...transferContent(recipient, token, amount) }, price);
  // The fee of a transfer does not depend on the amount, so for "all" a little is enough to find it out.
  const costs = await estimateCosts(ask, draft(wanted ?? (token ? owned : 1n), 0n), price);
  const left = balances.native - costs.highestFee - (token ? 0n : (wanted ?? 0n));
  if (left < 0n || (!token && wanted === undefined && left === 0n)) throw needsMore(-left, symbol);
  return finish(ask, draft(wanted ?? (token ? owned : left), costs.gas), costs);
}

const needsMore = (missing: bigint, symbol: string) =>
  new TransferError(
    'not-enough-for-fee',
    `You need about ${formatAmount(roundUp(missing), NATIVE_DECIMALS)} ${symbol} more to pay the fee of the network.`,
  );

/** Somebody, usually a contract, who may spend a token of an account. */
export interface Permission {
  readonly from: Address;
  readonly token: Address;
  readonly spender: Address;
}

/** Prepares a transaction that takes back a permission to spend a token. */
export async function prepareRevoke(
  ask: Ask,
  { chainId, symbol }: Place,
  { from, token, spender }: Permission,
  nextNonce: number,
): Promise<Prepared> {
  const [balances, price, count] = await Promise.all([
    getBalances(ask, from, []),
    currentGasPrice(ask),
    ask('eth_getTransactionCount', [from, 'pending'], readNumber),
  ]);
  const content: Content = {
    to: token,
    value: 0n,
    data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, 0n] }),
  };
  const nonce = Math.max(count, nextNonce);
  const draft = (gas: bigint) => withPrice({ chainId, from, nonce, gas, ...content }, price);
  const costs = await estimateCosts(ask, draft(0n), price);
  const left = balances.native - costs.highestFee;
  if (left < 0n) throw needsMore(-left, symbol);
  return finish(ask, draft(costs.gas), costs);
}

/** Turns what a website wants into a transaction that is ready to sign. Only a trial can tell what it would do. */
export async function prepareCall(
  ask: Ask,
  { chainId, symbol }: Place,
  { from, to, value, data, leastGas }: Call,
  nextNonce: number,
): Promise<Priced> {
  const [balances, price, count] = await Promise.all([
    getBalances(ask, from, []),
    currentGasPrice(ask),
    ask('eth_getTransactionCount', [from, 'pending'], readNumber),
  ]);
  if (value > balances.native) {
    const [needed, has] = [value, balances.native].map((one) => formatAmount(one, NATIVE_DECIMALS));
    const message = `This takes ${String(needed)} ${symbol}, and you have ${String(has)}.`;
    throw new TransferError('not-enough', message);
  }
  const nonce = Math.max(count, nextNonce);
  const draft = (gas: bigint) => withPrice({ chainId, from, nonce, gas, to, value, data }, price);
  const costs = await estimateCosts(ask, draft(0n), price, leastGas);
  const left = balances.native - costs.highestFee - value;
  if (left < 0n) throw needsMore(-left, symbol);
  const { fee, highestFee } = costs;
  return { transaction: draft(costs.gas), fee, highestFee };
}

/** Two digits are enough to say how much is missing. */
function roundUp(amount: bigint): bigint {
  const step = 10n ** BigInt(Math.max(0, amount.toString().length - 2));
  return ((amount + step - 1n) / step) * step;
}

/**
 * Prepares a transaction that takes the place of one that is still waiting. It does the same for a higher fee, or
 * nothing at all: then it only sends nothing to the user's own account, and the first one can never happen.
 */
export async function prepareReplacement(
  ask: Ask,
  { symbol }: Pick<Place, 'symbol'>,
  old: Transaction,
  kind: 'speed-up' | 'cancel',
): Promise<Prepared> {
  const [balances, price, count] = await Promise.all([
    getBalances(ask, old.from, []),
    currentGasPrice(ask),
    ask('eth_getTransactionCount', [old.from, 'latest'], readNumber),
  ]);
  if (count > old.nonce) {
    throw new TransferError('already-done', 'Too late: the network has already processed it.');
  }
  const { chainId, from, nonce } = old;
  const content =
    kind === 'cancel'
      ? transferContent(from, null, 0n)
      : { to: old.to, value: old.value, data: old.data };
  const draft = (gas: bigint) =>
    outbid(withPrice({ chainId, from, nonce, gas, ...content }, price), old);
  const costs = await estimateCosts(ask, draft(0n), price);
  const next = draft(costs.gas);
  const highestFee = costs.gas * highestPriceOf(next) + costs.extra * 2n;
  if (balances.native < highestFee + next.value) {
    throw new TransferError('not-enough-for-fee', `You need more ${symbol} for a higher fee.`);
  }
  const fee = costs.usedGas * likelyPrice(next, price) + costs.extra;
  return finish(ask, next, { ...costs, fee, highestFee });
}

type Content = Pick<Transaction, 'to' | 'value' | 'data'>;

/** What a transfer looks like on a blockchain. Only a contract can move its token. */
export const transferContent = (
  recipient: Address,
  token: Pick<Token, 'address'> | null,
  amount: bigint,
): Content =>
  token
    ? {
        to: token.address,
        value: 0n,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: 'transfer',
          args: [recipient, amount],
        }),
      }
    : { to: recipient, value: amount, data: '0x' };

type Unpriced = Pick<Transaction, 'chainId' | 'from' | 'to' | 'nonce' | 'gas' | 'value' | 'data'>;

const withPrice = (rest: Unpriced, price: GasPrice): Transaction =>
  price.type === 'legacy'
    ? { type: 'legacy', ...rest, gasPrice: price.gasPrice }
    : {
        type: 'eip1559',
        ...rest,
        maxFeePerGas: highestPrice(price),
        maxPriorityFeePerGas: price.tip,
      };

/** Block producers take a replacement only if it pays at least 10% more. */
const raise = (amount: bigint) => (amount * 9n) / 8n + 1n;
const larger = (one: bigint, other: bigint) => (one > other ? one : other);

function outbid(next: Transaction, old: Transaction): Transaction {
  if (next.type === 'legacy' || old.type === 'legacy') {
    const gasPrice = larger(highestPriceOf(next), raise(highestPriceOf(old)));
    const { chainId, from, to, nonce, gas, value, data } = next;
    return { type: 'legacy', chainId, from, to, nonce, gas, value, data, gasPrice };
  }
  const tip = larger(next.maxPriorityFeePerGas, raise(old.maxPriorityFeePerGas));
  const most = larger(next.maxFeePerGas, raise(old.maxFeePerGas));
  return { ...next, maxPriorityFeePerGas: tip, maxFeePerGas: larger(most, tip) };
}

const highestPriceOf = (transaction: Transaction) =>
  transaction.type === 'legacy' ? transaction.gasPrice : transaction.maxFeePerGas;

function likelyPrice(transaction: Transaction, price: GasPrice): bigint {
  if (transaction.type === 'legacy' || price.type === 'legacy') return highestPriceOf(transaction);
  const likely = price.baseFee + transaction.maxPriorityFeePerGas;
  return likely < transaction.maxFeePerGas ? likely : transaction.maxFeePerGas;
}

interface Costs {
  /** The limit in the transaction. */
  readonly gas: bigint;
  readonly usedGas: bigint;
  /** What Optimism, Base and similar networks charge on top of gas. */
  readonly extra: bigint;
  readonly fee: bigint;
  readonly highestFee: bigint;
}

async function estimateCosts(
  ask: Ask,
  draft: Transaction,
  price: GasPrice,
  leastGas = 0n,
): Promise<Costs> {
  const usedGas = await estimateGas(ask, draft);
  // Contracts can need a little more by the time they run. A plain transfer cannot.
  const enough = draft.data === '0x' && usedGas <= 21_000n ? usedGas : (usedGas * 5n) / 4n;
  const gas = larger(enough, leastGas);
  const [data, operator] = await Promise.all([
    dataFee(ask, serializeTransaction({ ...draft, gas })),
    operatorFee(ask, gas),
  ]);
  const extra = data + operator;
  return {
    gas,
    usedGas,
    extra,
    fee: usedGas * usualPrice(price) + extra,
    // The price of the data cannot be limited, so there has to be enough for twice as much.
    highestFee: gas * highestPrice(price) + extra * 2n,
  };
}

async function estimateGas(ask: Ask, { from, to, value, data }: Transaction): Promise<bigint> {
  try {
    const call = { from, to, value: `0x${value.toString(16)}`, data };
    return await ask('eth_estimateGas', [call], readQuantity);
  } catch (error) {
    throw error instanceof Reverted ? wouldFail() : error;
  }
}

async function finish(
  ask: Ask,
  transaction: Transaction,
  { fee, highestFee }: Costs,
): Promise<Prepared> {
  const { kind, recipient, token, amount } = describeTransaction(transaction);
  const prepared = { transaction, fee, highestFee };
  // Something that a website wanted, again with a higher fee. The estimate shows that it would not fail.
  if (kind === 'call' || kind === 'create') return { ...prepared, received: null };
  const movements = await simulate(ask, transaction);
  // The currency of a network always arrives. A token does whatever its contract says.
  if (kind !== 'send' || token === null) return { ...prepared, received: amount };
  const received = movements
    ?.filter((movement) => movement.token === token && movement.to === recipient)
    .reduce((sum, movement) => sum + movement.amount, 0n);
  if (received === 0n) {
    throw new TransferError(
      'would-fail',
      'The recipient would get nothing. This token may be a fake.',
    );
  }
  return { ...prepared, received: received ?? null };
}

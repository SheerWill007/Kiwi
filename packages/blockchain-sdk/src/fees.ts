import type { Hex } from '@kiwi-wallet/shared-types';
import { encodeFunctionData, formatUnits, serializeTransaction } from 'viem';

import type { Ask, Connections } from './connections.ts';
import { NetworkError, Reverted } from './errors.ts';
import type { Network } from './networks.ts';
import { readList, readObject, readQuantity } from './read.ts';

/** What a unit of gas costs now. Older networks have a single price, all others a base fee and a tip. */
export type GasPrice =
  | { readonly type: 'eip1559'; readonly baseFee: bigint; readonly tip: bigint }
  | { readonly type: 'legacy'; readonly gasPrice: bigint };

/** What a unit of gas will probably cost. */
export const usualPrice = (price: GasPrice): bigint =>
  price.type === 'legacy' ? price.gasPrice : price.baseFee + price.tip;

/** The base fee can double before the transaction gets too cheap. Only what is needed is really paid. */
export const highestPrice = (price: GasPrice): bigint =>
  price.type === 'legacy' ? price.gasPrice : price.baseFee * 2n + price.tip;

const BLOCKS = '0xa';
const MIDDLE = 50;

export async function currentGasPrice(ask: Ask): Promise<GasPrice> {
  const isLegacy = await ask(
    'eth_getBlockByNumber',
    ['latest', false],
    (block) => readObject(block)['baseFeePerGas'] === undefined,
  );
  if (isLegacy) return { type: 'legacy', gasPrice: await ask('eth_gasPrice', [], readQuantity) };

  const [{ baseFee, tip }, suggested] = await Promise.all([
    ask('eth_feeHistory', [BLOCKS, 'latest', [MIDDLE]], readFeeHistory),
    orElse(0n, ask('eth_maxPriorityFeePerGas', [], readQuantity)),
  ]);
  // Some networks have a lowest tip that they accept, and a server suggests at least that.
  return { type: 'eip1559', baseFee, tip: tip > suggested ? tip : suggested };
}

/** The base fee of the next block, and what people usually add to it for the block producer. */
function readFeeHistory(answer: unknown): { baseFee: bigint; tip: bigint } {
  const { baseFeePerGas, reward } = readObject(answer);
  const baseFee = readList(baseFeePerGas, readQuantity).at(-1);
  if (baseFee === undefined) throw new TypeError('There is no base fee.');
  const tips = readList(reward, (block) => readList(block, readQuantity)[0] ?? 0n)
    // An empty block says nothing about what people pay.
    .filter((tip) => tip > 0n)
    .sort((one, other) => (one < other ? -1 : 1));
  return { baseFee, tip: tips[Math.floor(tips.length / 2)] ?? 0n };
}

/** A contract that Optimism, Base and all networks built like them have at this address. */
const GAS_PRICE_ORACLE = '0x420000000000000000000000000000000000000F';
const ABI = [
  {
    type: 'function',
    name: 'getL1Fee',
    stateMutability: 'view',
    inputs: [{ name: 'unsignedTransaction', type: 'bytes' }],
    outputs: [{ type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'getOperatorFee',
    stateMutability: 'view',
    inputs: [{ name: 'gasUsed', type: 'uint256' }],
    outputs: [{ type: 'uint256' }],
  },
] as const;

/**
 * What a network charges for the data that it stores on Ethereum. Every network is asked, because the ones that
 * the user adds may have this fee too.
 */
export const dataFee = (ask: Ask, unsigned: Hex): Promise<bigint> =>
  askOracle(ask, encodeFunctionData({ abi: ABI, functionName: 'getL1Fee', args: [unsigned] }));

/** What the operator of a network may charge on top. */
export const operatorFee = (ask: Ask, gas: bigint): Promise<bigint> =>
  askOracle(ask, encodeFunctionData({ abi: ABI, functionName: 'getOperatorFee', args: [gas] }));

async function askOracle(ask: Ask, data: Hex): Promise<bigint> {
  try {
    return await ask('eth_call', [{ to: GAS_PRICE_ORACLE, data }, 'latest'], (answer) =>
      // No contract there, so no such fee.
      answer === '0x' ? 0n : readQuantity(answer),
    );
  } catch (error) {
    // An older version of the contract, from before this fee existed.
    if (error instanceof Reverted) return 0n;
    throw error;
  }
}

/** Two addresses that nobody has the key to. The first one holds a little of almost every currency. */
const FROM = '0x000000000000000000000000000000000000dEaD';
const TO = '0x00000000000000000000000000000000DeaDBeef';

/**
 * What it costs now to send the currency of a network to somebody, as a decimal number in that currency.
 * This covers everything: the gas, and on networks like Optimism and Base the fee for the data that they
 * store on Ethereum.
 */
export async function transferFee(
  connections: Connections,
  network: Pick<Network, 'name' | 'chainId' | 'servers'>,
): Promise<string> {
  const ask = connections.to(network);
  // An ordinary transfer. Its size matters for the data, and the numbers in it hardly do.
  const example = serializeTransaction({
    type: 'eip1559',
    chainId: network.chainId,
    nonce: 100,
    gas: 21_000n,
    to: TO,
    value: 123_456_789_012_345_678n,
    maxFeePerGas: 1_234_567_890n,
    maxPriorityFeePerGas: 123_456_789n,
  });
  const gasNeeded = transferGas(ask);
  const [gas, price, data, operator] = await Promise.all([
    gasNeeded,
    currentGasPrice(ask),
    dataFee(ask, example),
    gasNeeded.then((gas) => operatorFee(ask, gas)),
  ]);
  return formatUnits(gas * usualPrice(price) + data + operator, 18);
}

/** Networks no longer agree that a transfer takes 21,000 gas, so this asks. */
async function transferGas(ask: Ask): Promise<bigint> {
  const estimate = (value: string) =>
    ask('eth_estimateGas', [{ from: FROM, to: TO, value }], readQuantity);
  try {
    return await estimate('0x1');
  } catch {
    // The first address holds nothing here.
    return estimate('0x0');
  }
}

async function orElse<T>(otherwise: T, promise: Promise<T>): Promise<T> {
  try {
    return await promise;
  } catch (error) {
    if (error instanceof NetworkError) return otherwise;
    throw error;
  }
}

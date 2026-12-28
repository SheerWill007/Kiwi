import { encodeFunctionData, formatUnits, serializeTransaction } from 'viem';

import type { Connections } from './connections.ts';
import { NetworkError, Reverted } from './errors.ts';
import type { Network } from './networks.ts';
import { readList, readObject, readQuantity } from './read.ts';

type Ask = <T>(
  method: string,
  params: readonly unknown[],
  read: (answer: unknown) => T,
) => Promise<T>;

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
  const ask: Ask = (method, params, read) => connections.ask(network, method, params, read);
  const gasNeeded = transferGas(ask);
  const [gas, price, data, operator] = await Promise.all([
    gasNeeded,
    pricePerGas(ask),
    dataFee(ask, network.chainId),
    gasNeeded.then((gas) => operatorFee(ask, gas)),
  ]);
  return formatUnits(gas * price + data + operator, 18);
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

const BLOCKS = '0xa';
const MIDDLE = 50;

/** The base fee of the next block, plus what people usually add to it for the block producer. */
async function pricePerGas(ask: Ask): Promise<bigint> {
  try {
    return await ask('eth_feeHistory', [BLOCKS, 'latest', [MIDDLE]], readFeeHistory);
  } catch (error) {
    if (!(error instanceof NetworkError)) throw error;
    // Older networks have a single price and no history.
    return ask('eth_gasPrice', [], readQuantity);
  }
}

function readFeeHistory(answer: unknown): bigint {
  const { baseFeePerGas, reward } = readObject(answer);
  const nextBaseFee = readList(baseFeePerGas, readQuantity).at(-1) ?? 0n;
  const tips = readList(reward, (block) => readList(block, readQuantity)[0] ?? 0n)
    // An empty block says nothing about what people pay.
    .filter((tip) => tip > 0n)
    .sort((one, other) => (one < other ? -1 : 1));
  return nextBaseFee + (tips[Math.floor(tips.length / 2)] ?? 0n);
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
function dataFee(ask: Ask, chainId: number): Promise<bigint> {
  // An ordinary transfer. Its size matters, and the numbers in it hardly do.
  const transaction = serializeTransaction({
    type: 'eip1559',
    chainId,
    nonce: 100,
    gas: 21_000n,
    to: TO,
    value: 123_456_789_012_345_678n,
    maxFeePerGas: 1_234_567_890n,
    maxPriorityFeePerGas: 123_456_789n,
  });
  const data = encodeFunctionData({ abi: ABI, functionName: 'getL1Fee', args: [transaction] });
  return callOracle(ask, data);
}

/** What the operator of a network may charge on top. */
const operatorFee = (ask: Ask, gas: bigint) =>
  callOracle(ask, encodeFunctionData({ abi: ABI, functionName: 'getOperatorFee', args: [gas] }));

async function callOracle(ask: Ask, data: `0x${string}`): Promise<bigint> {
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

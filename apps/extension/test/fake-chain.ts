import type { Token } from '@kiwi-wallet/blockchain-sdk';
import {
  decodeFunctionData,
  encodeFunctionResult,
  erc20Abi,
  type Hex,
  keccak256,
  multicall3Abi,
  padHex,
  parseTransaction,
  recoverTransactionAddress,
  toHex,
} from 'viem';

type Params = readonly unknown[];
interface CallTo {
  readonly to: string;
  readonly from?: string;
  readonly data?: Hex;
  readonly value?: Hex;
}
interface Waiting {
  readonly hash: Hex;
  readonly from: string;
  readonly nonce: number;
  readonly call: CallTo;
}

const GWEI = 1_000_000_000n;
const GAS = 21_000n;
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const APPROVAL = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925';
/** Kiwi puts this contract here while it tries something out. It answers with the balance of its caller. */
const PROBE = '0x6b69776900000000000000000000000000000001';
const same = (address: string) => address.toLowerCase();
const word = (amount: bigint) => padHex(toHex(amount), { size: 32 });

/** What a contract does to its caller. Whoever writes the test decides. */
interface Program {
  readonly fails?: boolean;
  /** The change of the currency of the network, besides what was sent along. */
  readonly native?: bigint;
  /** The change of each token, by its address. */
  readonly tokens?: Readonly<Record<string, bigint>>;
  readonly logs?: readonly object[];
}

/** Just enough of a blockchain, in memory: balances, tokens, and blocks that are made when a test says so. */
export function fakeChain(chainId: number) {
  const money = new Map<string, bigint>();
  const tokens = new Map<string, Token & { owned: Map<string, bigint> }>();
  const used = new Map<string, number>();
  const contracts = new Set<string>();
  const programs = new Map<string, Program>();
  const receipts = new Map<Hex, object>();
  let waiting: Waiting[] = [];
  let block = 1000;
  /** Every address whose balance somebody asked for. */
  const seen = new Set<string>();
  /** Set this to make the network refuse whatever is sent. */
  const refusal: { message?: string } = {};

  const balance = (address: string) => money.get(same(address)) ?? 0n;
  const move = (from: Map<string, bigint>, to: string, by: string, amount: bigint) => {
    from.set(same(by), (from.get(same(by)) ?? 0n) - amount);
    from.set(same(to), (from.get(same(to)) ?? 0n) + amount);
  };
  const readData = (data: Hex = '0x') => {
    try {
      return decodeFunctionData({ abi: erc20Abi, data });
    } catch {
      return undefined;
    }
  };
  const transferIn = (data?: Hex) => {
    const found = readData(data);
    return found?.functionName === 'transfer'
      ? { to: found.args[0], amount: found.args[1] }
      : undefined;
  };

  /** Runs calls one after the other, on a copy of the balances. */
  function simulate(calls: readonly CallTo[]): object[] {
    const changes = new Map<string, bigint>();
    const add = (key: string, amount: bigint) =>
      changes.set(key, (changes.get(key) ?? 0n) + amount);
    return calls.map(({ from = '', to, data, value = '0x0' }) => {
      const [me, target] = [same(from), same(to)];
      const answer = (returnData: Hex, logs: readonly object[] = []) => ({
        status: '0x1',
        returnData,
        logs,
      });
      if (target === PROBE) return answer(word(balance(me) + (changes.get(me) ?? 0n)));

      const call = readData(data);
      const token = tokens.get(target);
      if (token && call?.functionName === 'balanceOf') {
        const owned = token.owned.get(same(call.args[0])) ?? 0n;
        return answer(word(owned + (changes.get(`${target} ${me}`) ?? 0n)));
      }
      const program = programs.get(target);
      if (program?.fails) return { status: '0x0', returnData: '0x', logs: [] };
      add(me, (program?.native ?? 0n) - BigInt(value));
      for (const [address, amount] of Object.entries(program?.tokens ?? {})) {
        add(`${same(address)} ${me}`, amount);
      }
      if (program) return answer('0x', program.logs);
      if (token && call?.functionName === 'approve') {
        const topics = [APPROVAL, padHex(from as Hex), padHex(call.args[0])];
        return answer(word(1n), [{ address: to, topics, data: word(call.args[1]) }]);
      }
      const transfer = transferIn(data) ?? { to, amount: BigInt(value) };
      const address = token ? to : `0x${'e'.repeat(40)}`;
      if (token) add(`${target} ${me}`, -transfer.amount);
      const topics = [TRANSFER, padHex(from as Hex), padHex(transfer.to as Hex)];
      return answer('0x', [{ address, topics, data: word(transfer.amount) }]);
    });
  }

  /** What a contract answers to a question that changes nothing. */
  function ask(to: string, data: Hex): Hex {
    const token = tokens.get(same(to));
    if (token) {
      const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data });
      const answers: Record<string, unknown> = { ...token, totalSupply: 10n ** 30n };
      if (functionName === 'balanceOf') {
        seen.add(same(args[0]));
        answers['balanceOf'] = token.owned.get(same(args[0])) ?? 0n;
      }
      const result = answers[functionName] as never;
      return encodeFunctionResult({ abi: erc20Abi, functionName, result });
    }
    if (same(to) !== '0xca11bde05977b3631167028862be2a173976ca11') return '0x';
    const { functionName, args } = decodeFunctionData({ abi: multicall3Abi, data });
    if (functionName === 'getEthBalance') {
      return encodeFunctionResult({ abi: multicall3Abi, functionName, result: balance(args[0]) });
    }
    if (functionName !== 'aggregate3') return '0x';
    const result = args[0].map(({ target, callData }) => {
      const returnData = ask(target, callData);
      return { success: true, returnData };
    });
    return encodeFunctionResult({ abi: multicall3Abi, functionName, result });
  }

  const answers: Record<string, unknown> = {
    eth_chainId: toHex(chainId),
    eth_blockNumber: () => toHex(block),
    eth_getBlockByNumber: { baseFeePerGas: toHex(GWEI) },
    eth_feeHistory: { baseFeePerGas: [toHex(GWEI)], reward: [], gasUsedRatio: [] },
    eth_maxPriorityFeePerGas: '0x0',
    eth_estimateGas: toHex(GAS),
    eth_getBalance: ([address]: Params) => {
      seen.add(same(address as string));
      return toHex(balance(address as string));
    },
    eth_getCode: ([address]: Params) => (contracts.has(same(address as string)) ? '0x60' : '0x'),
    eth_getTransactionCount: ([address, when]: Params) => {
      const from = same(address as string);
      const pending = when === 'pending' ? waiting.filter((one) => one.from === from).length : 0;
      return toHex((used.get(from) ?? 0) + pending);
    },
    eth_call: ([{ to, data }]: [CallTo]) => ask(to, data ?? '0x'),
    eth_simulateV1: ([{ blockStateCalls }]: [{ blockStateCalls: { calls: CallTo[] }[] }]) => [
      { calls: simulate(blockStateCalls.flatMap(({ calls }) => calls)) },
    ],
    eth_sendRawTransaction: async ([raw]: [Hex]) => {
      if (refusal.message !== undefined) return new Error(refusal.message);
      const { to, value, data, nonce } = parseTransaction(raw);
      const from = same(await recoverTransactionAddress({ serializedTransaction: raw as never }));
      const hash = keccak256(raw);
      const call = { to: to ?? '', data: data ?? '0x', value: toHex(value ?? 0n) };
      // One with the same number takes the place of the first.
      waiting = [
        ...waiting.filter((one) => one.from !== from || one.nonce !== (nonce ?? 0)),
        { hash, from, nonce: nonce ?? 0, call },
      ];
      return hash;
    },
    eth_getTransactionByHash: ([hash]: Params) =>
      waiting.some((one) => one.hash === hash) ? { hash } : null,
    eth_getTransactionReceipt: ([hash]: Params) => receipts.get(hash as Hex) ?? null,
  };

  return {
    answers,
    seen,
    refusal,
    contracts,
    /** Puts a program at an address. */
    install: (address: string, program: Program) => {
      programs.set(same(address), program);
      contracts.add(same(address));
    },
    /** The hashes of what waits for a block. */
    waiting: () => waiting.map(({ hash }) => hash),
    forget: () => {
      waiting = [];
    },
    give: (address: string, amount: bigint) => money.set(same(address), amount),
    addToken: (token: Token, owned: Record<string, bigint> = {}) => {
      const entries = Object.entries(owned).map(([who, amount]) => [same(who), amount] as const);
      tokens.set(same(token.address), { ...token, owned: new Map(entries) });
      contracts.add(same(token.address));
    },
    balance,
    /** Makes a block out of everything that is waiting, and some empty ones after it. */
    mine: (more = 0) => {
      block += 1;
      for (const { hash, from, nonce, call } of waiting) {
        const token = tokens.get(same(call.to));
        const transfer = transferIn(call.data);
        if (token && transfer) move(token.owned, transfer.to, from, transfer.amount);
        else move(money, call.to, from, BigInt(call.value ?? 0));
        money.set(from, balance(from) - GAS * GWEI);
        used.set(from, nonce + 1);
        receipts.set(hash, {
          transactionHash: hash,
          status: '0x1',
          blockNumber: toHex(block),
          gasUsed: toHex(GAS),
          effectiveGasPrice: toHex(GWEI),
        });
      }
      waiting = [];
      block += more;
    },
  };
}

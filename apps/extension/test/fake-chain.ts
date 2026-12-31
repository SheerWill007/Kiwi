import type { Token } from '@kiwi-wallet/blockchain-sdk';
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  erc1155Abi,
  erc20Abi,
  erc721Abi,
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
const TRANSFER_SINGLE = '0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62';
const APPROVAL = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925';
const APPROVAL_FOR_ALL = '0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31';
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

/** A collection of NFTs. */
interface Collection {
  readonly standard: 'erc721' | 'erc1155';
  readonly name: string;
  /** Whether it can say what somebody owns. */
  readonly canList?: boolean;
  /** Where it says that its metadata is. */
  readonly uri?: string;
  /** Whether it only says yes to a transfer, and does nothing of its own. */
  readonly pretends?: boolean;
  /** Somebody who may move everything here from the start, whatever the owners say. */
  readonly opensTo?: string;
}
const INTERFACES = { erc721: '0x80ac58cd', erc1155: '0xd9b67a26', list: '0x780e9d63' } as const;
const text = (value: string) => encodeAbiParameters([{ type: 'string' }], [value]);

/** Just enough of a blockchain, in memory: balances, tokens, and blocks that are made when a test says so. */
export function fakeChain(chainId: number) {
  const money = new Map<string, bigint>();
  const tokens = new Map<string, Token & { owned: Map<string, bigint> }>();
  /** For each item, how many of it somebody owns. */
  const collections = new Map<string, Collection & { items: Map<bigint, Map<string, bigint>> }>();
  /** Who may move what in a collection: "collection owner operator" for all of it, "collection id" for an item. */
  const allowed = new Map<string, string>();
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

  const readNftData = (data: Hex = '0x') => {
    try {
      return decodeFunctionData({ abi: [...erc721Abi, ...erc1155Abi], data });
    } catch {
      return undefined;
    }
  };
  /** An item that a call would move. */
  const itemIn = (data?: Hex) => {
    const call = readNftData(data);
    if (call?.functionName !== 'safeTransferFrom') return undefined;
    const [from, to, id, amount] = call.args;
    return { from, to, id, amount: typeof amount === 'bigint' ? amount : 1n };
  };

  /** What a call would change about the permissions of a collection. An empty text takes one back. */
  const permissionIn = (from: string, to: string, data?: Hex) => {
    const call = collections.has(same(to)) ? readNftData(data) : undefined;
    if (call?.functionName === 'setApprovalForAll') {
      const [operator, isAllowed] = call.args;
      const key = [to, from, operator].map(same).join(' ');
      const topics = [APPROVAL_FOR_ALL, padHex(from as Hex), padHex(operator)];
      const log = { address: to, topics, data: word(isAllowed ? 1n : 0n) };
      return { key, operator: isAllowed ? same(operator) : '', log };
    }
    if (call?.functionName === 'approve') {
      const [operator, id] = call.args;
      const topics = [APPROVAL, padHex(from as Hex), padHex(operator), word(id)];
      const log = { address: to, topics, data: '0x' };
      return { key: `${same(to)} ${String(id)}`, operator: same(operator), log };
    }
    return undefined;
  };

  /** Runs calls one after the other, on a copy of the balances. */
  function simulate(calls: readonly CallTo[]): object[] {
    const changes = new Map<string, bigint>();
    const add = (key: string, amount: bigint) =>
      changes.set(key, (changes.get(key) ?? 0n) + amount);
    const permissions = new Map(allowed);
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
      const collection = collections.get(target);
      const item = collection && itemIn(data);
      if (collection?.pretends) return answer('0x', program?.logs);
      const permission = permissionIn(from, to, data);
      if (permission) {
        permissions.set(permission.key, permission.operator);
        return answer('0x', [permission.log, ...(program?.logs ?? [])]);
      }
      const isQuestion = ['getApproved', 'isApprovedForAll'].includes(
        readNftData(data)?.functionName ?? '',
      );
      if (collection && isQuestion) {
        return answer(askCollection(target, data ?? '0x', permissions));
      }
      if (item) {
        const people = [item.from, item.to].map((one) => padHex(one));
        const isUnique = collection.standard === 'erc721';
        const log = isUnique
          ? { topics: [TRANSFER, ...people, word(item.id)], data: '0x' }
          : {
              topics: [TRANSFER_SINGLE, padHex(from as Hex), ...people],
              data: `${word(item.id)}${word(item.amount).slice(2)}`,
            };
        return answer('0x', [{ address: to, ...log }, ...(program?.logs ?? [])]);
      }
      if (program) return answer('0x', program.logs);
      if (token && call?.functionName === 'approve') {
        const topics = [APPROVAL, padHex(from as Hex), padHex(call.args[0])];
        return answer(word(1n), [{ address: to, topics, data: word(call.args[1]) }]);
      }
      const transfer = transferIn(data) ?? { to, amount: BigInt(value) };
      // Networks with EIP-7708 report their own currency at this address.
      const address = token ? to : `0x${'f'.repeat(39)}e`;
      if (token) add(`${target} ${me}`, -transfer.amount);
      const topics = [TRANSFER, padHex(from as Hex), padHex(transfer.to as Hex)];
      return answer('0x', [{ address, topics, data: word(transfer.amount) }]);
    });
  }

  /** What a collection answers. Like a real one, it says nothing about an item that does not exist. */
  function askCollection(address: string, data: Hex, permissions = allowed): Hex {
    const collection = collections.get(address);
    const call = readNftData(data);
    if (!collection || !call) return '0x';
    const { standard, name, canList = false, uri = '', opensTo = '', items } = collection;
    const ownedBy = (owner: string) =>
      [...items].filter(([, owners]) => (owners.get(same(owner)) ?? 0n) > 0n).map(([id]) => id);
    switch (call.functionName) {
      case 'supportsInterface': {
        const known: string[] = [INTERFACES[standard], ...(canList ? [INTERFACES.list] : [])];
        return word(known.includes(call.args[0]) ? 1n : 0n);
      }
      case 'name':
        return text(name);
      case 'totalSupply':
        return word(BigInt(items.size));
      case 'tokenURI':
      case 'uri':
        return text(uri);
      case 'isApprovedForAll': {
        const key = [address, ...call.args].map(same).join(' ');
        const isOpen = same(call.args[1]) === same(opensTo);
        return word(isOpen || (permissions.get(key) ?? '') !== '' ? 1n : 0n);
      }
      case 'getApproved':
        return padHex((permissions.get(`${address} ${String(call.args[0])}`) ?? '0x') as Hex);
      case 'ownerOf': {
        const owners = [...(items.get(call.args[0]) ?? [])].filter(([, amount]) => amount > 0n);
        return owners[0] ? padHex(owners[0][0] as Hex) : '0x';
      }
      case 'balanceOf': {
        const [owner, id] = call.args as readonly [string, bigint?];
        seen.add(same(owner));
        return word(
          id === undefined
            ? BigInt(ownedBy(owner).length)
            : (items.get(id)?.get(same(owner)) ?? 0n),
        );
      }
      case 'tokenOfOwnerByIndex': {
        const id = ownedBy(call.args[0])[Number(call.args[1])];
        return id === undefined ? '0x' : word(id);
      }
      default:
        return '0x';
    }
  }

  /** What a contract answers to a question that changes nothing. */
  function ask(to: string, data: Hex): Hex {
    if (collections.has(same(to))) return askCollection(same(to), data);
    const token = tokens.get(same(to));
    if (token) {
      const question = readData(data);
      if (!question) return '0x';
      const { functionName, args } = question;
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
    /** `owned` says for each item who has how many of it. */
    addCollection: (
      address: string,
      collection: Collection,
      owned: Readonly<Record<string, Readonly<Record<string, bigint>>>> = {},
    ) => {
      const items = Object.entries(owned).map(([id, owners]) => {
        const amounts = Object.entries(owners).map(([who, amount]) => [same(who), amount] as const);
        return [BigInt(id), new Map(amounts)] as const;
      });
      collections.set(same(address), { ...collection, items: new Map(items) });
      contracts.add(same(address));
    },
    /** Lets somebody move an item, or everything in a collection. */
    allow: (collection: string, owner: string, operator: string, id?: bigint) => {
      const key = id === undefined ? [collection, owner, operator] : [collection, String(id)];
      allowed.set(key.map(same).join(' '), same(operator));
    },
    balance,
    /** Makes a block out of everything that is waiting, and some empty ones after it. */
    mine: (more = 0) => {
      block += 1;
      for (const { hash, from, nonce, call } of waiting) {
        const token = tokens.get(same(call.to));
        const transfer = transferIn(call.data);
        const item = itemIn(call.data);
        const owners = item && collections.get(same(call.to))?.items.get(item.id);
        const permission = permissionIn(from, call.to, call.data);
        if (permission) allowed.set(permission.key, permission.operator);
        else if (owners) move(owners, item.to, from, item.amount);
        else if (token && transfer) move(token.owned, transfer.to, from, transfer.amount);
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

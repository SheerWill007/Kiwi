import type { Address } from '@kiwi-wallet/shared-types';
import { decodeFunctionResult, encodeFunctionData, erc721Abi, zeroAddress } from 'viem';

import type { Ask } from './connections.ts';
import { type Call, readContracts } from './contracts.ts';
import { findEffects } from './effects.ts';
import { TransferError } from './errors.ts';
import { countOwned, type Nft, type PreparedNft } from './nfts.ts';
import { tryOut } from './simulation.ts';
import { type Place, prepareCall } from './transfer.ts';

/** Somebody who may move NFTs of an account without asking. */
export interface NftPermission {
  readonly contract: Address;
  /** The number of a single item, or `null` for everything in the collection, now and later. */
  readonly id: string | null;
  readonly operator: Address;
}

/** What to ask about. */
export interface Suspicion {
  readonly items: readonly Pick<Nft, 'contract' | 'id' | 'standard'>[];
  /** Collections of which the account may have nothing at the moment. */
  readonly collections: readonly Address[];
  readonly operators: readonly Address[];
}

/** More than this at once would be too much for one question. */
const MOST_AT_ONCE = 300;

/** Whether somebody may move everything in a collection. Both kinds of collections have this question. */
const askForAll = (
  account: Address,
  contract: Address,
  operator: Address,
): Call<NftPermission | null> => {
  const about = { abi: erc721Abi, functionName: 'isApprovedForAll' } as const;
  return {
    to: contract,
    data: encodeFunctionData({ ...about, args: [account, operator] }),
    read: (data) =>
      decodeFunctionResult({ ...about, data }) ? { contract, id: null, operator } : null,
  };
};

/** Who may move a single item. Only items that exist once have somebody like that. */
const askForItem = (
  account: Address,
  { contract, id }: Pick<Nft, 'contract' | 'id'>,
): Call<NftPermission | null> => {
  const about = { abi: erc721Abi, functionName: 'getApproved' } as const;
  return {
    to: contract,
    data: encodeFunctionData({ ...about, args: [BigInt(id)] }),
    read: (data) => {
      const operator = decodeFunctionResult({ ...about, data });
      return operator === zeroAddress || operator === account ? null : { contract, id, operator };
    },
  };
};

/**
 * Finds out who may move NFTs of an account. A blockchain has no list of that. It only says whether a certain address
 * may, so nobody turns up here whom Kiwi has not asked about.
 */
export async function findNftPermissions(
  ask: Ask,
  account: Address,
  { items, collections, operators }: Suspicion,
): Promise<NftPermission[]> {
  const contracts = [...new Set([...collections, ...items.map(({ contract }) => contract)])];
  const unique = items.filter(({ standard }) => standard === 'erc721');
  const questions = [
    ...contracts.flatMap((contract) =>
      [...new Set(operators)].map((operator) => askForAll(account, contract, operator)),
    ),
    ...unique.map((item) => askForItem(account, item)),
  ];
  const found: NftPermission[] = [];
  for (let at = 0; at < questions.length; at += MOST_AT_ONCE) {
    const answers = await readContracts(ask, questions.slice(at, at + MOST_AT_ONCE));
    found.push(...answers.flatMap((answer) => answer ?? []));
  }
  // An item can have a new owner by now, and then this is no longer about the account.
  const single = found.flatMap(({ contract, id }) =>
    id === null ? [] : [{ contract, id, standard: 'erc721' as const }],
  );
  const amounts = await countOwned(ask, account, single);
  const isOwn = ({ contract, id }: NftPermission) =>
    single.some((one, at) => one.contract === contract && one.id === id && amounts[at] === 1n);
  return found.filter((permission) => permission.id === null || isOwn(permission));
}

/**
 * Prepares to take such a permission back, or says why that cannot work. Whoever made a collection wrote its contract,
 * so it is tried out first. `listed` are the tokens that the user knows.
 */
export async function prepareNftRevoke(
  ask: Ask,
  place: Place,
  from: Address,
  { contract, id, operator }: NftPermission,
  nextNonce: number,
  listed: readonly Address[],
): Promise<PreparedNft> {
  const data =
    id === null
      ? encodeFunctionData({
          abi: erc721Abi,
          functionName: 'setApprovalForAll',
          args: [operator, false],
        })
      : encodeFunctionData({
          abi: erc721Abi,
          functionName: 'approve',
          args: [zeroAddress, BigInt(id)],
        });
  const call = { from, to: contract, value: 0n, data, leastGas: 0n, chainId: null };
  const priced = await prepareCall(ask, place, call, nextNonce);
  const effects = await findEffects(ask, priced.transaction, listed);
  if (!effects) return { ...priced, isTried: false };

  const { changes, items, grants } = effects;
  if (
    grants.length > 0 ||
    changes.some(({ amount }) => amount < 0n) ||
    items.some(({ isIncoming }) => !isIncoming)
  ) {
    throw new TransferError(
      'would-fail',
      'This collection would take something instead, so Kiwi did not prepare it.',
    );
  }
  const question =
    id === null ? askForAll(from, contract, operator) : askForItem(from, { contract, id });
  const trials = await tryOut(ask, [priced.transaction, { from, ...question }]);
  const after = trials?.[1];
  // Some collections let a marketplace move everything from the start, whatever the owners say.
  if (after?.hasWorked && after.answer !== '0x' && question.read(after.answer) !== null) {
    throw new TransferError(
      'would-fail',
      'This collection itself gives that permission, so it cannot be taken back. You would only pay the fee.',
    );
  }
  return { ...priced, isTried: true };
}

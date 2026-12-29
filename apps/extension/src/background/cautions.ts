import * as sdk from '@kiwi-wallet/blockchain-sdk';

export const NATIVE_DECIMALS = 18;

/** What is suspicious about a token. Anybody can make one with any name. */
export function aboutToken(
  token: sdk.TokenView,
  { chainId, symbol }: Pick<sdk.Network, 'chainId' | 'symbol'>,
): sdk.Caution[] {
  if (token.isVerified) return [];
  const of = sdk.imitated(token, chainId, symbol);
  return of === undefined
    ? [{ kind: 'unverified', isDangerous: false }]
    : [{ kind: 'imitation', isDangerous: true, of }];
}

/** About as much as it takes to transfer a token. */
const TRANSFER_GAS = 65_000n;
/**
 * More than any honest transfer needs. With the rules that Ethereum plans for 2027, a unique NFT takes about 350,000 to
 * get to somebody who has none yet.
 */
const MUCH_GAS = 1_000_000n;

/**
 * A contract that turns something simple, such as a transfer, into a lot of work. Some are made to waste the money of
 * whoever uses them, or to let them pay for something else. If that is cheap, it is only said.
 */
export function aboutWork(
  { fee, transaction: { gas } }: sdk.Priced,
  { highFee }: sdk.Network,
): sdk.Caution[] {
  if (gas <= MUCH_GAS) return [];
  const isDangerous = highFee !== undefined && fee > sdk.parseAmount(highFee, NATIVE_DECIMALS);
  return [{ kind: 'much-work', isDangerous }];
}

/**
 * A fee far above the usual one. The network may be busy, or the server may be lying. What takes more work than a
 * transfer, such as making a contract, costs more in proportion, and that is nothing unusual.
 */
export function aboutFee(
  { fee, transaction: { gas } }: sdk.Priced,
  { highFee }: sdk.Network,
): sdk.Caution[] {
  if (highFee === undefined) return [];
  const forTransfer = sdk.parseAmount(highFee, NATIVE_DECIMALS);
  const most = gas > TRANSFER_GAS ? (forTransfer * gas) / TRANSFER_GAS : forTransfer;
  return fee > most ? [{ kind: 'unusual-fee', isDangerous: true }] : [];
}

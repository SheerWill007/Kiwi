import * as sdk from '@kiwi-wallet/blockchain-sdk';
import type { Address, Hex } from '@kiwi-wallet/shared-types';
import { readTypedData } from '@kiwi-wallet/wallet-core';

import { CODES } from '../page/wire.ts';
import type { Wish } from './site-memory.ts';
import type { Site } from './site-settings.ts';

/** A refusal that the website gets to see. */
export class SiteError extends Error {
  override readonly name = 'SiteError';
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

const invalid = (message: string) => new SiteError(CODES.invalidParams, message);
export const notAllowed = () =>
  new SiteError(CODES.unauthorized, 'The user has not allowed this. Ask with eth_requestAccounts.');

/** Methods that other wallets know and Kiwi refuses, with the reason for the people who make websites. */
const REFUSED: ReadonlyMap<string, string> = new Map([
  ['eth_sign', 'Kiwi refuses eth_sign, because it can hide a transaction. Use personal_sign.'],
  ['eth_signTransaction', 'Kiwi sends what it signs. Use eth_sendTransaction.'],
  ['eth_signTypedData', 'Kiwi knows only version 4 of this. Use eth_signTypedData_v4.'],
  ['eth_signTypedData_v1', 'Kiwi knows only version 4 of this. Use eth_signTypedData_v4.'],
  ['eth_signTypedData_v3', 'Kiwi knows only version 4 of this. Use eth_signTypedData_v4.'],
]);

export const unsupported = (method: string) =>
  new SiteError(
    CODES.unsupported,
    REFUSED.get(method) ?? `Kiwi does not know ${method.slice(0, 60)}.`,
  );

/** Kiwi shares accounts and nothing else, so a request for more than that is a misunderstanding. */
export function requireOnlyAccounts([permissions]: readonly unknown[]): void {
  const names = Object.keys(asObject(permissions));
  if (names.length !== 1 || names[0] !== 'eth_accounts') {
    throw invalid('The only permission in Kiwi is eth_accounts.');
  }
}

/** Methods for which the user has to decide something. An app that is not in this browser can ask nothing else. */
const ASKS_USER: ReadonlySet<string> = new Set([
  'eth_sendTransaction',
  'eth_signTypedData_v4',
  'personal_sign',
  'wallet_addEthereumChain',
  'wallet_switchEthereumChain',
]);
export const asksUser = (method: string): boolean => ASKS_USER.has(method);

/**
 * Turns a request into something that the user can decide about, or says why that is not possible. Whatever is wrong
 * with it is found here, before any window opens. `undefined` means that there is nothing to decide, because it is so
 * already.
 */
export function readWish(
  method: string,
  params: readonly unknown[],
  { account, chainId }: Pick<Site, 'account' | 'chainId'>,
  networks: sdk.NetworkSettings,
): Wish | undefined {
  switch (method) {
    case 'personal_sign':
      return { kind: 'message', account, message: readMessage(params, account) };
    case 'eth_signTypedData_v4': {
      const [address, data] = params;
      requireAccount(address, account);
      const { data: checked } = readTypedData(
        typeof data === 'string' ? parse(data) : data,
        chainId,
      );
      return { kind: 'typed-data', account, chainId, data: checked };
    }
    case 'eth_sendTransaction': {
      const [call] = params;
      const { from, chainId: wanted } = sdk.readCall(call);
      requireAccount(from, account);
      if (wanted !== null && wanted !== chainId) {
        throw invalid('This transaction is for another network. Use wallet_switchEthereumChain.');
      }
      return { kind: 'transaction', account, chainId, call };
    }
    case 'wallet_switchEthereumChain': {
      const wanted = readChainId(asObject(params[0])['chainId']);
      if (wanted === chainId) return undefined;
      if (!sdk.listNetworks(networks).some((network) => network.chainId === wanted)) {
        const message = 'Kiwi does not have this network. Ask with wallet_addEthereumChain.';
        throw new SiteError(CODES.unknownNetwork, message);
      }
      return { kind: 'switch-network', chainId: wanted };
    }
    case 'wallet_addEthereumChain': {
      const network = readNetwork(asObject(params[0]));
      if (network.chainId === chainId) return undefined;
      // One that is already there is never replaced, whatever the website says about it.
      if (sdk.listNetworks(networks).some((known) => known.chainId === network.chainId)) {
        return { kind: 'switch-network', chainId: network.chainId };
      }
      const { added } = sdk.addNetwork(networks, network);
      return { kind: 'add-network', network: added.at(-1) ?? network };
    }
    default:
      throw unsupported(method);
  }
}

/** The message comes first and the account second. Some websites have it the other way round. */
function readMessage([first, second]: readonly unknown[], account: Address): Hex {
  const isSwapped = isSame(first, account) && !isSame(second, account);
  const [message, address] = isSwapped ? [second, first] : [first, second];
  if (typeof message !== 'string') throw invalid('There is no message.');
  requireAccount(address, account);
  // Bytes are written with 0x. Everything else is the message itself.
  if (/^0x(?:[0-9a-f]{2})*$/i.test(message)) return message.toLowerCase() as Hex;
  const bytes = Array.from(new TextEncoder().encode(message));
  return `0x${bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

function readNetwork(input: Record<string, unknown>): sdk.AddedNetwork {
  const { chainName, nativeCurrency, rpcUrls } = input;
  const { symbol, decimals } = asObject(nativeCurrency);
  if (typeof chainName !== 'string' || typeof symbol !== 'string') {
    throw invalid('The network needs a name and a currency.');
  }
  if (decimals !== 18) throw invalid('Kiwi needs a currency with 18 decimals.');
  const server = [rpcUrls].flat().find((url) => typeof url === 'string' && isUsable(url));
  if (typeof server !== 'string') throw invalid('The network needs a server with HTTPS.');
  return {
    chainId: readChainId(input['chainId']),
    name: sdk.cleanText(chainName, sdk.MAX_NETWORK_NAME),
    symbol: sdk.cleanText(symbol, sdk.MAX_SYMBOL),
    server,
  };
}

function isUsable(server: string): boolean {
  try {
    sdk.checkServerAddress(server);
    return true;
  } catch {
    return false;
  }
}

function readChainId(value: unknown): number {
  const isHex = typeof value === 'string' && /^0x[0-9a-f]{1,16}$/i.test(value);
  const chainId = isHex ? Number(value) : undefined;
  if (!sdk.isChainId(chainId)) throw invalid('A chain ID is a hexadecimal text such as 0x1.');
  return chainId;
}

/** A website can only ask for the account that the user has chosen for it. */
function requireAccount(address: unknown, account: Address): void {
  if (!isSame(address, account)) {
    throw new SiteError(CODES.unauthorized, 'The user has not allowed this account.');
  }
}

const isSame = (value: unknown, account: Address) =>
  typeof value === 'string' && value.toLowerCase() === account.toLowerCase();

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) throw invalid('Something is missing.');
  return value as Record<string, unknown>;
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw invalid('This is not JSON.');
  }
}

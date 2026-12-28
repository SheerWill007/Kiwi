import { NetworkError } from './errors.ts';
import { BUILT_IN, isChainId, type Network } from './networks.ts';
import { checkServerAddress } from './server-address.ts';

/** A network that the user added. */
export interface AddedNetwork {
  readonly chainId: number;
  readonly name: string;
  readonly symbol: string;
  readonly server: string;
}

/** Everything the user can change about networks. The functions here take it and return a changed copy. */
export interface NetworkSettings {
  /** The chain ID of the network in use. */
  readonly selected: number;
  /** The user's own server for a built-in network, by chain ID. */
  readonly servers: Readonly<Record<string, string>>;
  readonly added: readonly AddedNetwork[];
}

export const MAX_NETWORK_NAME = 32;
export const MAX_SYMBOL = 11;
export const MAX_ADDED = 50;

export const DEFAULT_SETTINGS: NetworkSettings = { selected: 1, servers: {}, added: [] };

export function listNetworks({ servers, added }: NetworkSettings): Network[] {
  return [
    ...BUILT_IN.map((network) => {
      const own = servers[String(network.chainId)];
      const hasOwnServer = own !== undefined;
      return {
        ...network,
        servers: hasOwnServer ? [own] : network.servers,
        hasOwnServer,
        isBuiltIn: true,
      };
    }),
    ...added.map(({ server, ...network }) => ({
      ...network,
      servers: [server],
      hasOwnServer: true,
      isBuiltIn: false,
      isTest: false,
    })),
  ];
}

export function findNetwork(settings: NetworkSettings, chainId: number): Network {
  const network = listNetworks(settings).find((one) => one.chainId === chainId);
  if (!network) throw new NetworkError('network-missing', 'This network is not in your wallet.');
  return network;
}

export function selectNetwork(settings: NetworkSettings, chainId: number): NetworkSettings {
  return { ...settings, selected: findNetwork(settings, chainId).chainId };
}

/**
 * Adds a network and switches to it. It can never take the place of another one: a chain ID or a name that is
 * already in use is refused.
 */
export function addNetwork(settings: NetworkSettings, input: AddedNetwork): NetworkSettings {
  const { chainId } = input;
  if (!isChainId(chainId)) {
    throw new NetworkError('server-chain', 'Kiwi cannot use a network with this chain ID.');
  }
  const existing = listNetworks(settings).find((network) => network.chainId === chainId);
  if (existing) {
    throw new NetworkError('network-exists', `This is ${existing.name}, which Kiwi already has.`);
  }
  if (settings.added.length >= MAX_ADDED) {
    throw new NetworkError('network-limit', `You can add ${String(MAX_ADDED)} networks.`);
  }

  const name = tidy(input.name);
  if (!isShort(name, MAX_NETWORK_NAME)) {
    const most = String(MAX_NETWORK_NAME);
    throw new NetworkError('network-name', `A name needs 1 to ${most} visible characters.`);
  }
  if (isNameTaken(settings, name)) {
    throw new NetworkError('network-name', 'Another network already has this name.');
  }
  const symbol = tidy(input.symbol);
  if (!isShort(symbol, MAX_SYMBOL) || symbol.includes(' ')) {
    const most = String(MAX_SYMBOL);
    throw new NetworkError('network-symbol', `Use 1 to ${most} characters, such as ETH.`);
  }
  const server = checkServerAddress(input.server);
  return {
    ...settings,
    selected: chainId,
    added: [...settings.added, { chainId, name, symbol, server }],
  };
}

/** Removes a network that the user added. */
export function removeNetwork(settings: NetworkSettings, chainId: number): NetworkSettings {
  const added = settings.added.filter((network) => network.chainId !== chainId);
  if (added.length === settings.added.length) {
    throw new NetworkError('network-missing', 'You can only remove networks that you added.');
  }
  const selected = settings.selected === chainId ? DEFAULT_SETTINGS.selected : settings.selected;
  return { ...settings, selected, added };
}

/** Uses the user's own server for a network, and no other. */
export function setServer(
  settings: NetworkSettings,
  chainId: number,
  address: string,
): NetworkSettings {
  const { isBuiltIn } = findNetwork(settings, chainId);
  const server = checkServerAddress(address);
  if (isBuiltIn) {
    return { ...settings, servers: { ...settings.servers, [String(chainId)]: server } };
  }
  const added = settings.added.map((one) => (one.chainId === chainId ? { ...one, server } : one));
  return { ...settings, added };
}

/** Goes back to the servers that come with Kiwi. */
export function resetServer(settings: NetworkSettings, chainId: number): NetworkSettings {
  const others = Object.entries(settings.servers).filter(([id]) => id !== String(chainId));
  return { ...settings, servers: Object.fromEntries(others) };
}

/**
 * Reads settings that were stored earlier, with the same rules as when the user typed them. An update of Kiwi
 * may have added or removed a network in the meantime, and that must not cost the user the others.
 */
export function readSettings(value: unknown): NetworkSettings {
  const stored = asObject(value);
  const isBuiltIn = (chainId: number) => BUILT_IN.some((network) => network.chainId === chainId);
  let settings = DEFAULT_SETTINGS;

  for (const [chainId, server] of Object.entries(asObject(stored['servers']))) {
    if (isBuiltIn(Number(chainId))) settings = setServer(settings, Number(chainId), asText(server));
  }
  if (!Array.isArray(stored['added'])) throw unreadable();
  for (const item of stored['added']) {
    const network = asObject(item);
    const chainId = network['chainId'] as number;
    const server = asText(network['server']);
    if (isBuiltIn(chainId)) {
      settings = setServer(settings, chainId, server);
      continue;
    }
    const symbol = asText(network['symbol']);
    const given = asText(network['name']);
    const name = isNameTaken(settings, given) ? `Network ${String(chainId)}` : given;
    settings = addNetwork(settings, { chainId, name, symbol, server });
  }

  const inUse = listNetworks(settings).find(({ chainId }) => chainId === stored['selected']);
  return { ...settings, selected: inUse?.chainId ?? DEFAULT_SETTINGS.selected };
}

const unreadable = () => new TypeError('These network settings cannot be read.');

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) throw unreadable();
  return value as Record<string, unknown>;
}

function asText(value: unknown): string {
  if (typeof value !== 'string') throw unreadable();
  return value;
}

const isNameTaken = (settings: NetworkSettings, name: string) =>
  listNetworks(settings).some((network) => network.name.toLowerCase() === name.toLowerCase());

const tidy = (text: string) => text.normalize('NFC').replace(/\s+/g, ' ').trim();

/** Invisible characters could make two different names look the same. */
const isShort = (text: string, most: number) =>
  text !== '' && Array.from(text).length <= most && !/\p{C}/u.test(text);

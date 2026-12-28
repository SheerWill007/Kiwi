import { describe, expect, test } from 'vitest';

import { BUILT_IN } from '../src/networks.ts';
import {
  addNetwork,
  DEFAULT_SETTINGS,
  findNetwork,
  listNetworks,
  MAX_ADDED,
  type NetworkSettings,
  readSettings,
  removeNetwork,
  resetServer,
  selectNetwork,
  setServer,
} from '../src/settings.ts';

const GNOSIS = {
  chainId: 100,
  name: 'Gnosis',
  symbol: 'XDAI',
  server: 'https://rpc.gnosischain.com/',
};
const added = addNetwork(DEFAULT_SETTINGS, GNOSIS);

const codeOf = (action: () => unknown) => {
  try {
    action();
    return 'no error';
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
};

describe('built-in networks', () => {
  test('are the seven that Kiwi promises, with their chain IDs and currencies', () => {
    expect(BUILT_IN.map(({ name, chainId, symbol }) => [name, chainId, symbol])).toEqual([
      ['Ethereum', 1, 'ETH'],
      ['Polygon', 137, 'POL'],
      ['BNB Smart Chain', 56, 'BNB'],
      ['Arbitrum One', 42161, 'ETH'],
      ['Optimism', 10, 'ETH'],
      ['Base', 8453, 'ETH'],
      ['Sepolia', 11155111, 'SepoliaETH'],
    ]);
  });

  test('have a second server from another company, both with HTTPS', () => {
    for (const { name, servers } of BUILT_IN) {
      const hosts = servers.map((server) =>
        new URL(server).hostname.split('.').slice(-2).join('.'),
      );
      expect(new Set(hosts).size, name).toBeGreaterThanOrEqual(2);
      for (const server of servers) expect(server).toMatch(/^https:\/\//);
      // In the form that the check of an address returns.
      for (const server of servers) expect(new URL(server).href).toBe(server);
    }
  });

  test('start with Ethereum', () => {
    expect(findNetwork(DEFAULT_SETTINGS, DEFAULT_SETTINGS.selected).name).toBe('Ethereum');
  });
});

describe('adding a network', () => {
  test('switches to it, and uses only its own server', () => {
    expect(added.selected).toBe(100);
    expect(listNetworks(added)).toHaveLength(8);
    expect(findNetwork(added, 100)).toEqual({
      chainId: 100,
      name: 'Gnosis',
      symbol: 'XDAI',
      servers: ['https://rpc.gnosischain.com/'],
      hasOwnServer: true,
      isBuiltIn: false,
      isTest: false,
    });
  });

  test.each([
    ['the chain ID of a built-in network', { chainId: 1 }, 'network-exists'],
    ['the chain ID of a network that is already there', { name: 'Other' }, 'network-exists'],
    ['the name of a built-in network', { chainId: 5, name: ' ethereum ' }, 'network-name'],
    ['no name', { chainId: 5, name: '  ' }, 'network-name'],
    ['a name that is too long', { chainId: 5, name: 'x'.repeat(33) }, 'network-name'],
    ['an invisible character', { chainId: 5, name: 'Ether\u200beum' }, 'network-name'],
    ['a character that reverses text', { chainId: 5, name: 'a\u202eb' }, 'network-name'],
    ['no currency', { chainId: 5, name: 'New', symbol: '' }, 'network-symbol'],
    ['a sentence as currency', { chainId: 5, name: 'New', symbol: 'send me' }, 'network-symbol'],
    ['a server without HTTPS', { chainId: 5, name: 'New', server: 'http://a.b' }, 'server-address'],
    ['chain ID 0', { chainId: 0 }, 'server-chain'],
    ['a chain ID that is no whole number', { chainId: 1.5 }, 'server-chain'],
    ['a chain ID that wallet-core cannot sign for', { chainId: 2 ** 53 - 1 }, 'server-chain'],
  ])('refuses %s', (_, change, code) => {
    expect(codeOf(() => addNetwork(added, { ...GNOSIS, ...change }))).toBe(code);
  });

  test('has a limit', () => {
    let settings = DEFAULT_SETTINGS;
    for (let count = 1; count <= MAX_ADDED; count++) {
      settings = addNetwork(settings, { ...GNOSIS, chainId: 1e6 + count, name: String(count) });
    }
    expect(codeOf(() => addNetwork(settings, GNOSIS))).toBe('network-limit');
  });
});

describe('removing a network', () => {
  test('goes back to Ethereum if it was in use', () => {
    expect(removeNetwork(added, 100)).toEqual(DEFAULT_SETTINGS);
    expect(removeNetwork(selectNetwork(added, 10), 100).selected).toBe(10);
  });

  test('works only for networks that the user added', () => {
    expect(codeOf(() => removeNetwork(added, 1))).toBe('network-missing');
    expect(codeOf(() => removeNetwork(added, 5))).toBe('network-missing');
  });
});

test('only a network that is there can be selected', () => {
  expect(selectNetwork(added, 137).selected).toBe(137);
  expect(codeOf(() => selectNetwork(added, 5))).toBe('network-missing');
});

describe('the user’s own server', () => {
  const OWN = 'https://node.example/key';

  test('replaces all others, so that nobody else is asked', () => {
    const settings = setServer(DEFAULT_SETTINGS, 1, OWN);
    expect(findNetwork(settings, 1)).toMatchObject({ servers: [OWN], hasOwnServer: true });
    expect(findNetwork(settings, 10).hasOwnServer).toBe(false);
    expect(resetServer(settings, 1)).toEqual(DEFAULT_SETTINGS);
  });

  test('works for added networks too', () => {
    expect(findNetwork(setServer(added, 100, OWN), 100).servers).toEqual([OWN]);
  });

  test('has to be a valid address on a network that is there', () => {
    expect(codeOf(() => setServer(added, 1, 'ftp://node.example'))).toBe('server-address');
    expect(codeOf(() => setServer(added, 5, OWN))).toBe('network-missing');
  });
});

describe('reading stored settings', () => {
  const stored = (settings: object): unknown => JSON.parse(JSON.stringify(settings));

  test('gives back what was stored', () => {
    const settings = setServer(selectNetwork(added, 137), 1, 'http://localhost:8545/');
    expect(readSettings(stored(settings))).toEqual(settings);
  });

  test('keeps the user’s server when Kiwi has learned about the network since', () => {
    const old: NetworkSettings = {
      selected: 8453,
      servers: {},
      added: [{ ...GNOSIS, chainId: 8453, name: 'Base' }, GNOSIS],
    };
    const settings = readSettings(stored(old));
    expect(settings.added).toEqual([GNOSIS]);
    expect(settings.selected).toBe(8453);
    expect(findNetwork(settings, 8453).servers).toEqual([GNOSIS.server]);
  });

  test('renames a network whose name is built in now', () => {
    const old = { selected: 5, servers: {}, added: [{ ...GNOSIS, chainId: 5, name: 'Base' }] };
    expect(findNetwork(readSettings(stored(old)), 5).name).toBe('Network 5');
  });

  test('goes back to Ethereum when the network in use is gone', () => {
    const old = { selected: 5, servers: { 5: 'https://a.example/' }, added: [GNOSIS] };
    expect(readSettings(stored(old))).toEqual({ ...added, selected: 1 });
  });

  test.each([
    ['nothing', undefined],
    ['text', 'networks'],
    ['no list', { selected: 1, servers: {} }],
    ['a list of text', { selected: 1, servers: {}, added: ['Gnosis'] }],
    ['a server that is no text', { selected: 1, servers: { 1: 5 }, added: [] }],
    ['a server without HTTPS', { selected: 1, servers: { 1: 'http://a.b' }, added: [] }],
    ['a chain ID as text', { selected: 1, servers: {}, added: [{ ...GNOSIS, chainId: '100' }] }],
  ])('refuses %s', (_, value) => {
    expect(() => readSettings(value)).toThrow();
  });
});

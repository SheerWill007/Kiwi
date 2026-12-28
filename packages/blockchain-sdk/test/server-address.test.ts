import { describe, expect, test } from 'vitest';

import { checkServerAddress } from '../src/server-address.ts';

describe('the address of a server', () => {
  test.each([
    ['https://node.example', 'https://node.example/'],
    ['  https://node.example/v2/a-key?x=1 ', 'https://node.example/v2/a-key?x=1'],
    ['HTTPS://Node.Example:8443/', 'https://node.example:8443/'],
    ['http://localhost:8545', 'http://localhost:8545/'],
    ['http://127.0.0.1:8545', 'http://127.0.0.1:8545/'],
    // Shown in the form that gives a look-alike away.
    ['https://еthereum.example', 'https://xn--thereum-6gg.example/'],
  ])('%s is fine', (input, address) => {
    expect(checkServerAddress(input)).toBe(address);
  });

  test.each([
    '',
    'node.example',
    'http://node.example',
    'http://192.168.1.5:8545',
    'http://localhost.example',
    'http://127.0.0.1.example',
    'ws://localhost:8545',
    'wss://node.example',
    'ftp://node.example',
    'file:///C:/node',
    'javascript:alert(1)',
    'data:application/json,{}',
    'chrome-extension://abc/wallet.html',
    'https://user:password@node.example',
    'https://node.example/#part',
    `https://node.example/${'x'.repeat(500)}`,
  ])('%s is refused', (input) => {
    expect(() => checkServerAddress(input)).toThrow(
      expect.objectContaining({ code: 'server-address' }) as Error,
    );
  });
});

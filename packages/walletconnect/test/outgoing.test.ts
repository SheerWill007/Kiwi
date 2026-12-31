import { describe, expect, test } from 'vitest';

import { channelOf, open } from '../src/channel.ts';
import * as say from '../src/outgoing.ts';

const ACCOUNT = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const channel = channelOf('58e0254c211b858ef7896b00e3f36beeb13d568d47c6031c4218b87718061295');
const agreement = {
  account: ACCOUNT,
  chainIds: [1, 8453],
  needs: { methods: ['eth_sign', 'personal_sign'], events: ['connect'] },
} as const;
const WALLET = { name: 'Kiwi', description: 'A wallet', url: 'https://kiwi.example', icons: [] };
/** What the app finds in an envelope, and what the relay sees on it. */
const read = ({ topic, message, ...outside }: ReturnType<typeof say.pong>) => {
  expect(topic).toBe(channel.topic);
  return { ...outside, content: open(channel, message) };
};
const NAMESPACES = {
  eip155: {
    chains: ['eip155:1', 'eip155:8453'],
    accounts: [`eip155:1:${ACCOUNT}`, `eip155:8453:${ACCOUNT}`],
    methods: [
      'eth_sendTransaction',
      'eth_signTypedData_v4',
      'personal_sign',
      'wallet_addEthereumChain',
      'wallet_switchEthereumChain',
      'eth_sign',
    ],
    events: ['accountsChanged', 'chainChanged', 'connect'],
  },
};

// The tags and times are those of "RPC Methods" in the specification. The relay treats messages by them.
describe('what the wallet says', () => {
  test('yes, on the line where the app has asked, and what that means on the new one', () => {
    const publicKey = 'a3ad5e26070ddb2809200c6f56e739333512015bceeadbb8ea1731c4c7ddb207';
    expect(read(say.acceptProposal(channel, 5, publicKey))).toEqual({
      tag: 1101,
      ttl: 300,
      content: {
        id: 5,
        jsonrpc: '2.0',
        result: { relay: { protocol: 'irn' }, responderPublicKey: publicKey },
      },
    });
    const expiresAt = 1_798_700_000_999;
    const settlement = say.settle(channel, 6, { publicKey, wallet: WALLET, agreement, expiresAt });
    expect(read(settlement)).toEqual({
      tag: 1102,
      ttl: 300,
      content: {
        id: 6,
        jsonrpc: '2.0',
        method: 'wc_sessionSettle',
        params: {
          relay: { protocol: 'irn' },
          controller: { publicKey, metadata: WALLET },
          namespaces: NAMESPACES,
          expiry: 1_798_700_000,
        },
      },
    });
  });

  test('no, and whether that was the user', () => {
    const error = { code: 5000, message: 'The user said no.' };
    const content = { id: 5, jsonrpc: '2.0', error };
    expect(read(say.refuseProposal(channel, 5, error, false))).toEqual({
      tag: 1120,
      ttl: 300,
      content,
    });
    expect(read(say.refuseProposal(channel, 5, error, true))).toEqual({
      tag: 1121,
      ttl: 300,
      content,
    });
  });

  test('that something has changed', () => {
    const request = { id: 7, jsonrpc: '2.0' };
    expect(read(say.change(channel, 7, agreement))).toEqual({
      tag: 1104,
      ttl: 86_400,
      content: { ...request, method: 'wc_sessionUpdate', params: { namespaces: NAMESPACES } },
    });
    expect(read(say.tellAccount(channel, 7, ACCOUNT, 10))).toEqual({
      tag: 1110,
      ttl: 300,
      content: {
        ...request,
        method: 'wc_sessionEvent',
        params: { event: { name: 'accountsChanged', data: [ACCOUNT] }, chainId: 'eip155:10' },
      },
    });
    expect(read(say.extend(channel, 7, 1_798_700_000_000))).toEqual({
      tag: 1106,
      ttl: 86_400,
      content: { ...request, method: 'wc_sessionExtend', params: { expiry: 1_798_700_000 } },
    });
  });

  test('an answer, or why there is none', () => {
    const content = { id: 8, jsonrpc: '2.0' };
    expect(read(say.answer(channel, 8, { result: '0x12' }))).toEqual({
      tag: 1109,
      ttl: 300,
      content: { ...content, result: '0x12' },
    });
    // Nothing is an answer, too.
    expect(read(say.answer(channel, 8, { result: null })).content).toEqual({
      ...content,
      result: null,
    });
    const error = { code: 4001, message: 'The user said no.' };
    expect(read(say.answer(channel, 8, { error })).content).toEqual({ ...content, error });
  });

  test('that it is there, and goodbye', () => {
    expect(read(say.pong(channel, 9))).toEqual({
      tag: 1115,
      ttl: 86_400,
      content: { id: 9, jsonrpc: '2.0', result: true },
    });
    expect(read(say.goodbyeSeen(channel, 9))).toMatchObject({
      tag: 1113,
      content: { result: true },
    });
    expect(read(say.goodbye(channel, 9))).toEqual({
      tag: 1112,
      ttl: 86_400,
      content: {
        id: 9,
        jsonrpc: '2.0',
        method: 'wc_sessionDelete',
        params: { code: 6000, message: 'User disconnected.' },
      },
    });
  });
});

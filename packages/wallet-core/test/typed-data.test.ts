import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, expect, test } from 'vitest';

import { parsePrivateKey, Signer } from '../src/signer.ts';
import { hashStrictTypedData, readTypedData, type TypedData } from '../src/typed-data.ts';
import { errorCode } from './errors.ts';
import foundry from './vectors/foundry.json' with { type: 'json' };

const signer = new Signer(parsePrivateKey(foundry.privateKey));

const PERMIT = {
  types: {
    EIP712Domain: [
      { name: 'name', type: 'string' },
      { name: 'chainId', type: 'uint256' },
    ],
    Permit: [
      { name: 'spender', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'note', type: 'string' },
      { name: 'tags', type: 'bytes4[2]' },
      { name: 'details', type: 'Details' },
    ],
    Details: [{ name: 'final', type: 'bool' }],
  },
  primaryType: 'Permit',
  domain: { name: 'Token', chainId: 1 },
  message: {
    spender: '0x000000000022D473030F116dDEE9F6B43aC78BA3',
    value: 5,
    note: 'hi',
    tags: ['0x00000001', '0x00000002'],
    details: { final: true },
  },
} satisfies TypedData;

const hash = (data: TypedData, chainId = 1) => bytesToHex(hashStrictTypedData(data, chainId));
const withMessage = (changes: object) => ({
  ...PERMIT,
  message: { ...PERMIT.message, ...changes },
});
const withTypes = (changes: object) =>
  ({ ...PERMIT, types: { ...PERMIT.types, ...changes } }) as TypedData;

describe('known signatures', () => {
  test('the example from EIP-712', () => {
    const { data } = foundry.typedData[0] as { data: TypedData };
    expect(hash(data)).toBe('be609aee343fb3c4b28e1df9e632fca64fcfaede20f02e86244efddf30957bd2');
    const cow = new Signer(keccak_256(utf8ToBytes('cow')));
    expect(cow.signTypedData(data, 1)).toBe(
      '0x4355c47d63924e8a72e509b65029052eb6c299d53a04e167c5775fd466751c9d' +
        '07299936d304c153f6443dfa05f40ff007d72911b6f72307f996231605b91562' +
        '1c',
    );
  });

  test.each(foundry.typedData)('$label, compared with Foundry', ({ data, signature }) => {
    const domain: { chainId?: number } = data.domain;
    expect(signer.signTypedData(data, domain.chainId ?? 1)).toBe(signature);
  });
});

describe('the network', () => {
  test('must be the active one, if the request names it', () => {
    expect(errorCode(() => signer.signTypedData(PERMIT, 137))).toBe('wrong-chain');
    const polygon = { ...PERMIT, domain: { name: 'Token', chainId: '0x89' } };
    expect(errorCode(() => signer.signTypedData(polygon, 1))).toBe('wrong-chain');
    expect(errorCode(() => signer.signTypedData(polygon, 137))).toBe('no error');
  });

  test('cannot be named without being signed', () => {
    const unsigned = withTypes({ EIP712Domain: [{ name: 'name', type: 'string' }] });
    expect(errorCode(() => hash(unsigned))).toBe('typed-data');
  });
});

describe('every way to show one thing and sign another', () => {
  test.each([
    ['a field that the types do not mention', withMessage({ hidden: 'everything you own' })],
    ['the same inside a nested struct', withMessage({ details: { final: true, hidden: 1 } })],
    ['a missing field', withMessage({ note: undefined })],
    ['a missing nested struct', withMessage({ details: null })],
    ['a number JavaScript already rounded', withMessage({ value: 2 ** 53 + 2 })],
    ['a fraction', withMessage({ value: 1.5 })],
    ['a number with spaces', withMessage({ value: ' 5 ' })],
    ['an empty number', withMessage({ value: '' })],
    ['true instead of a number', withMessage({ value: true })],
    ['a negative amount', withMessage({ value: -1 })],
    ['a number that is too large', withMessage({ value: (2n ** 256n).toString() })],
    ['half of an emoji', withMessage({ note: '\ud83d' })],
    ['a number instead of text', withMessage({ note: 5 })],
    ['text instead of true', withMessage({ details: { final: 'false' } })],
    ['an address with a typing mistake', withMessage({ spender: `0x${'aB'.repeat(20)}` })],
    ['a short address', withMessage({ spender: '0x00' })],
    ['a list that is too long', withMessage({ tags: ['0x00000001', '0x00000002', '0x00000003'] })],
    ['a list that is too short', withMessage({ tags: ['0x00000001'] })],
    ['a list with a gap', withMessage({ tags: Object.assign([], { 1: '0x00000002' }) })],
    ['an object instead of a list', withMessage({ tags: { 0: '0x00000001', 1: '0x00000002' } })],
    ['fixed bytes of the wrong length', withMessage({ tags: ['0x000001', '0x00000002'] })],
  ])('refuses %s', (_, data) => {
    expect(errorCode(() => hash(data))).toBe('typed-data');
  });

  const field = (name: string, type: string) => ({ Permit: [{ name, type }] });
  test.each([
    ['two fields disguised as one', field('spender,uint256 value', 'address')],
    ['an empty field name', field('', 'address')],
    ['a field name that changes objects', field('__proto__', 'address')],
    ['a type that is not declared', field('spender', 'Missing')],
    ['a type every object has', field('spender', 'constructor')],
    ['an alias that EIP-712 does not have', field('spender', 'uint')],
    ['an odd size', field('spender', 'uint7')],
    ['a size that is too large', field('spender', 'uint264')],
    ['bytes33', field('spender', 'bytes33')],
    ['a broken list', field('spender', 'address[')],
    ['an endless list type', field('spender', `address${'[]'.repeat(100_000)}`)],
    ['two fields with one name', { Permit: [...PERMIT.types.Permit, ...PERMIT.types.Permit] }],
    ['a struct named like a basic type', { address: [{ name: 'x', type: 'string' }] }],
    ['a struct with a comma in its name', { 'A,B': [{ name: 'x', type: 'string' }] }],
    ['a definition that is not a list', { Permit: {} }],
  ])('refuses %s', (_, types) => {
    expect(errorCode(() => hash(withTypes(types)))).toBe('typed-data');
  });

  test.each([
    ['no domain type', { ...PERMIT, types: { Permit: PERMIT.types.Permit } }],
    ['no domain', { ...PERMIT, domain: undefined }],
    [
      'a domain field EIP-712 does not know',
      withTypes({ EIP712Domain: [{ name: 'network', type: 'string' }] }),
    ],
    [
      'a chain ID that is text',
      withTypes({
        EIP712Domain: [
          { name: 'name', type: 'string' },
          { name: 'chainId', type: 'string' },
        ],
      }),
    ],
    ['a primary type that is not declared', { ...PERMIT, primaryType: 'Other' }],
    ['a primary type every object has', { ...PERMIT, primaryType: 'toString' }],
    ['only a domain', { ...PERMIT, primaryType: 'EIP712Domain', message: {} }],
    ['nothing', {}],
    ['null', null],
    ['text', JSON.stringify(PERMIT)],
    ['a primary type that is not text', { ...PERMIT, primaryType: ['Permit'] }],
    ['an unknown field next to the message', { ...PERMIT, warning: 'none' }],
  ])('refuses %s', (_, data) => {
    expect(errorCode(() => hash(data as unknown as TypedData))).toBe('typed-data');
  });

  test('refuses an endless number at once, instead of freezing', () => {
    const started = performance.now();
    expect(errorCode(() => hash(withMessage({ value: '9'.repeat(5_000_000) })))).toBe('typed-data');
    expect(performance.now() - started).toBeLessThan(500);
  });

  test('refuses nesting that is too deep, instead of crashing', () => {
    const types = {
      EIP712Domain: [{ name: 'name', type: 'string' }],
      Node: [{ name: 'next', type: 'Node[]' }],
    };
    let message: { next: unknown[] } = { next: [] };
    for (let depth = 0; depth < 50_000; depth++) message = { next: [message] };
    const deep = { types, primaryType: 'Node', domain: { name: 'x' }, message };
    expect(errorCode(() => hash(deep))).toBe('typed-data');
  });
});

test('one number has one hash, however it is written', () => {
  const hashes = [5, '5', '0x5', '0x05', 5n].map((value) => hash(withMessage({ value })));
  expect(new Set(hashes)).toEqual(new Set([hash(PERMIT)]));
});

describe('typed data from a website', () => {
  test('is shown completely, in the order of its types', () => {
    const lower = PERMIT.message.spender.toLowerCase();
    const input = withMessage({ value: '0x64', spender: lower });
    const { domain, message } = readTypedData(input, 1);
    expect(domain).toEqual([
      { name: 'name', type: 'string', value: 'Token' },
      { name: 'chainId', type: 'uint256', value: '1' },
    ]);
    expect(message).toEqual([
      { name: 'spender', type: 'address', value: PERMIT.message.spender },
      { name: 'value', type: 'uint256', value: '100' },
      { name: 'note', type: 'string', value: 'hi' },
      {
        name: 'tags',
        type: 'bytes4[2]',
        value: [
          { name: '', type: 'bytes4', value: '0x00000001' },
          { name: '', type: 'bytes4', value: '0x00000002' },
        ],
      },
      {
        name: 'details',
        type: 'Details',
        value: [{ name: 'final', type: 'bool', value: 'true' }],
      },
    ]);
  });

  test('loses what the signature does not cover, at every depth', () => {
    const extended = {
      ...PERMIT,
      metadata: { looks: 'harmless' },
      domain: { ...PERMIT.domain, website: 'kiwi.example' },
      message: {
        ...PERMIT.message,
        hidden: 'everything you own',
        details: { final: true, hidden: 'more' },
      },
    };
    const { data, domain, message } = readTypedData(extended, 1);
    expect(data).toEqual(PERMIT);
    expect(hash(data)).toBe(hash(PERMIT));
    expect(JSON.stringify([domain, message])).not.toMatch(/hidden|kiwi\.example/);
  });

  test('inside lists too', () => {
    const list = {
      types: {
        EIP712Domain: [],
        Order: [{ name: 'items', type: 'Item[][1]' }],
        Item: [{ name: 'id', type: 'uint8' }],
      },
      primaryType: 'Order',
      domain: {},
      message: { items: [[{ id: 1, hidden: 1 }, { id: 2 }]] },
    };
    const { data, message } = readTypedData(list, 1);
    expect(data.message).toEqual({ items: [[{ id: 1 }, { id: 2 }]] });
    expect(message[0]?.value).toEqual([
      {
        name: '',
        type: 'Item[]',
        value: [
          { name: '', type: 'Item', value: [{ name: 'id', type: 'uint8', value: '1' }] },
          { name: '', type: 'Item', value: [{ name: 'id', type: 'uint8', value: '2' }] },
        ],
      },
    ]);
  });

  test('says nothing about a network, if the signature is good for all of them', () => {
    const unsigned = withTypes({ EIP712Domain: [{ name: 'name', type: 'string' }] });
    const { data, domain } = readTypedData(unsigned, 137);
    expect(data.domain).toEqual({ name: 'Token' });
    expect(domain.map(({ name }) => name)).toEqual(['name']);
  });

  test.each<[string, unknown, string]>([
    ['is for another network', { ...PERMIT, domain: { name: 'Token', chainId: 5 } }, 'wrong-chain'],
    ['lacks a field', { ...PERMIT, message: { spender: PERMIT.message.spender } }, 'typed-data'],
    ['has a rounded number', withMessage({ value: 2 ** 60 }), 'typed-data'],
    ['has a list instead of a structure', withMessage({ details: [] }), 'typed-data'],
    ['has a structure instead of a list', withMessage({ tags: { 0: '0x00000001' } }), 'typed-data'],
    ['has no types', { ...PERMIT, types: undefined }, 'typed-data'],
    ['has no main type', { ...PERMIT, primaryType: undefined }, 'typed-data'],
    ['has no domain', { ...PERMIT, domain: undefined }, 'typed-data'],
    ['is a text', JSON.stringify(PERMIT), 'typed-data'],
    ['is a list', [PERMIT], 'typed-data'],
    ['is nothing', null, 'typed-data'],
  ])('is refused before anybody sees it, if it %s', (_, input, code) => {
    expect(errorCode(() => readTypedData(input, 1))).toBe(code);
  });

  test('cannot keep Kiwi busy forever', () => {
    let nested: object = {};
    for (let depth = 0; depth < 100; depth++) nested = { next: nested };
    const input = {
      types: { EIP712Domain: [], Node: [{ name: 'next', type: 'Node' }] },
      primaryType: 'Node',
      domain: {},
      message: nested,
    };
    expect(errorCode(() => readTypedData(input, 1))).toBe('typed-data');
  });
});

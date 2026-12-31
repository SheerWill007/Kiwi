import { createPrivateKey, createPublicKey, diffieHellman, hkdfSync } from 'node:crypto';

import { x25519 } from '@noble/curves/ed25519.js';
import { hexToBytes } from '@noble/hashes/utils.js';
import { describe, expect, test } from 'vitest';

import { agree, channelOf, hashOf, isKey, newSecret, open, seal } from '../src/channel.ts';
import {
  fromBase64,
  fromBase64Url,
  parseObject,
  toBase58,
  toBase64Url,
  toUtf8,
} from '../src/encoding.ts';
import { proveName, signClaims } from '../src/relay-name.ts';
import specification from './vectors/specification.json' with { type: 'json' };

const KEY = specification.name.seed;

/** Changes one letter of an envelope. */
const damage = (sealed: string, at: number) =>
  `${sealed.slice(0, at)}${sealed[at] === 'A' ? 'B' : 'A'}${sealed.slice(at + 1)}`;

describe('a line between an app and the wallet', () => {
  test('is named by the hash of its key', () => {
    // sha256 of 32 zero bytes.
    expect(channelOf('0'.repeat(64)).topic).toBe(
      '66687aadf862bd776c8fc18b8e9f8e20089714856ee233b3902a591d0d5f2925',
    );
    expect(channelOf(KEY)).toEqual({ key: KEY, topic: expect.any(String) as unknown });
  });

  test('carries messages that only its two ends can read', () => {
    const channel = channelOf(newSecret());
    const message = { id: 1, text: 'Grüße 🥝', list: [1, { a: null }] };
    const sealed = seal(channel, message);
    expect(open(channel, sealed)).toEqual(message);
    expect(sealed).not.toContain(Buffer.from('text').toString('base64').slice(0, 5));
    expect(open(channelOf(newSecret()), sealed)).toBeUndefined();
    // The same message never looks the same twice.
    expect(seal(channel, message)).not.toBe(sealed);
  });

  test('notices when somebody has changed a message, wherever that is', () => {
    const channel = channelOf(KEY);
    const sealed = seal(channel, { id: 1, method: 'x' });
    for (let at = 0; at < sealed.length - 2; at++) {
      expect(open(channel, damage(sealed, at)), `letter ${String(at)}`).toBeUndefined();
    }
  });

  test.each([
    ['nothing', ''],
    ['no Base64', '***'],
    ['too little', 'AAAA'],
    ['no more than the beginning', Buffer.alloc(13).toString('base64')],
    ['a part of the end', Buffer.alloc(20).toString('base64')],
    ['only zeros', Buffer.alloc(60).toString('base64')],
  ])('does not stumble over %s', (_, sealed) => {
    expect(open(channelOf(KEY), sealed)).toBeUndefined();
  });

  test('only knows the envelope for people who have met', () => {
    const channel = channelOf(KEY);
    const bytes = fromBase64(seal(channel, { id: 1 })) ?? new Uint8Array();
    for (const kind of [1, 2, 3, 255]) {
      const other = Buffer.from(Uint8Array.from([kind, ...bytes.subarray(1)])).toString('base64');
      expect(open(channel, other)).toBeUndefined();
    }
  });

  test('carries objects and nothing else', () => {
    const channel = channelOf(KEY);
    for (const value of [[], [1], 'text', 5, null]) {
      expect(open(channel, seal(channel, value as object))).toBeUndefined();
    }
  });

  test('gets a key that both sides can work out, and nobody else', () => {
    const app = agree(agree(channelOf(KEY).key).publicKey);
    expect(isKey(app.publicKey) && isKey(app.channel.key) && isKey(app.channel.topic)).toBe(true);
    // Another secret every time.
    const [one, other] = [agree(app.publicKey), agree(app.publicKey)];
    expect(one.channel.key).not.toBe(other.channel.key);
    expect(one.publicKey).not.toBe(other.publicKey);
  });

  test('gets the key that the protocol describes, says the cryptography of Node', () => {
    const secret = hexToBytes(KEY);
    const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
    const own = { kty: 'OKP', crv: 'X25519', x: encode(x25519.getPublicKey(secret)) };
    const { channel, publicKey } = agree(Buffer.from(x25519.getPublicKey(secret)).toString('hex'));
    const theirs = { ...own, x: encode(hexToBytes(publicKey)) };
    const shared = diffieHellman({
      privateKey: createPrivateKey({ key: { ...own, d: encode(secret) }, format: 'jwk' }),
      publicKey: createPublicKey({ key: theirs, format: 'jwk' }),
    });
    const key = Buffer.from(hkdfSync('sha256', shared, '', '', 32)).toString('hex');
    expect(channel).toEqual(channelOf(key));
  });

  test.each([
    ['zero', '0'.repeat(64)],
    ['one', `01${'0'.repeat(62)}`],
    // A point of a small group, from RFC 7748 and the list at cr.yp.to/ecdh.html.
    ['a point of order 8', 'e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800'],
  ])(
    'is refused if the app uses a public key with which everybody knows the result: %s',
    (_, key) => {
      expect(() => agree(key)).toThrow();
    },
  );

  test('knows what a key looks like', () => {
    expect(isKey(KEY)).toBe(true);
    for (const wrong of ['', KEY.slice(1), `${KEY}0`, KEY.toUpperCase(), 'g'.repeat(64), 5, null]) {
      expect(isKey(wrong), String(wrong)).toBe(false);
    }
  });
});

describe('the name for the relay', () => {
  test('is signed as in the specification', () => {
    const { seed, claims, proof } = specification.name;
    expect(signClaims(seed, claims)).toBe(proof);
  });

  test('stays the same, with another proof for every connection', () => {
    const now = 1_798_700_000_123;
    const read = (proof: string) => {
      const bytes = fromBase64Url(proof.split('.')[1] ?? '') ?? new Uint8Array();
      return parseObject(new TextDecoder().decode(bytes)) ?? {};
    };
    const [one, other] = [1, 2].map(() => read(proveName(KEY, 'wss://relay.example', now)));
    expect(one).toEqual({
      iss: specification.name.iss,
      sub: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown,
      aud: 'wss://relay.example',
      iat: 1_798_700_000,
      exp: 1_798_786_400,
      act: 'client_auth',
    });
    expect(other?.['iss']).toBe(one?.['iss']);
    expect(other?.['sub']).not.toBe(one?.['sub']);
  });
});

describe('writing bytes as text', () => {
  test('in Base58, as in the draft of the IETF', () => {
    expect(toBase58(toUtf8('Hello World!'))).toBe('2NEpo7TZRRrLZSi2U');
    expect(toBase58(toUtf8('The quick brown fox jumps over the lazy dog.'))).toBe(
      'USm3fpXnKG5EUBx2ndxBDMPVciP5hGey2Jh4NDv6gmeo1LkMeiKrLJUUBk6Z',
    );
  });

  test('in Base64 for addresses', () => {
    const bytes = Uint8Array.of(251, 255, 254, 1);
    expect(toBase64Url(bytes)).toBe('-__-AQ');
    expect(fromBase64Url('-__-AQ')).toEqual(bytes);
    expect(fromBase64Url('?')).toBeUndefined();
  });

  test('hashes as everybody else does', () => {
    expect(hashOf(toUtf8('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

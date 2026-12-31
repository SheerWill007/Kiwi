import { createHash, generateKeyPairSync, sign } from 'node:crypto';

/** WalletConnect's own server, which says where it has seen an app. */
export function fakeHints(now: () => number = Date.now) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x = '', y = '' } = publicKey.export({ format: 'jwk' });
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const hour = 60 * 60;
  return {
    key: { x, y },
    /** What the server answers if somebody asks for its key. */
    answer: () => ({
      publicKey: { crv: 'P-256', ext: true, key_ops: ['verify'], kty: 'EC', x, y },
      expiresAt: Math.floor(now() / 1000) + 24 * hour,
    }),
    /** What the server says about one message. */
    about(message: string, claims: object = {}, header: object = { alg: 'ES256', typ: 'JWT' }) {
      const text = `${encode(header)}.${encode({
        exp: Math.floor(now() / 1000) + hour,
        id: createHash('sha256').update(message).digest('hex'),
        origin: 'https://swap.example',
        isScam: null,
        isVerified: true,
        ...claims,
      })}`;
      const signature = sign('sha256', Buffer.from(text), {
        key: privateKey,
        dsaEncoding: 'ieee-p1363',
      });
      return `${text}.${signature.toString('base64url')}`;
    },
  };
}

import { hashOf } from './channel.ts';
import { asObject, fromBase64Url, parseObject, toUtf8 } from './encoding.ts';
import { WalletConnectError } from './errors.ts';

/**
 * Where WalletConnect's own server has seen the app that sent a message. This is a hint and no proof: the server
 * confirms a website to whoever asks for it in its name, and a program that is no browser can do that as well. So it
 * is good for a warning, and never a reason to trust somebody.
 */
export interface Hint {
  /** The website, exactly as a browser writes it. */
  readonly origin: string;
  /** Whether others have reported this website. */
  readonly isScam: boolean;
}

/** What the server signs with. */
export interface HintKey {
  readonly x: string;
  readonly y: string;
  /** Milliseconds since 1970. */
  readonly expiresAt: number;
}

const PATIENCE = 5_000;
const MAX_ANSWER = 5_000;

/** Loads the key from the address of that server. The question is the same for everybody. */
export async function loadHintKey(
  address: string,
  { fetch = globalThis.fetch }: { readonly fetch?: typeof globalThis.fetch } = {},
): Promise<HintKey> {
  const response = await fetch(`${address}/v3/public-key`, {
    signal: AbortSignal.timeout(PATIENCE),
    redirect: 'error',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
  const text = await response.text();
  const { publicKey, expiresAt } = (text.length < MAX_ANSWER ? parseObject(text) : undefined) ?? {};
  const { x, y } = asObject(publicKey) ?? {};
  if (typeof x !== 'string' || typeof y !== 'string' || !Number.isSafeInteger(expiresAt)) {
    throw new WalletConnectError('app-relay', 'WalletConnect’s server says nothing useful.');
  }
  return { x, y, expiresAt: Number(expiresAt) * 1000 };
}

/** Reads what comes along with a message. `undefined` if it is missing, wrong, or about another message. */
export async function readHint(
  attestation: string,
  /** The message in its envelope, exactly as it arrived. */
  message: string,
  { x, y }: HintKey,
  now: number,
): Promise<Hint | undefined> {
  const [header = '', claims = '', signature = ''] = attestation.split('.');
  const read = (part: string) => {
    const bytes = fromBase64Url(part);
    return bytes && parseObject(new TextDecoder().decode(bytes));
  };
  const bytes = fromBase64Url(signature);
  if (!bytes || read(header)?.['alg'] !== 'ES256') return undefined;
  try {
    const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
    const point = { kty: 'EC', crv: 'P-256', x, y };
    const key = await crypto.subtle.importKey('jwk', point, algorithm, false, ['verify']);
    const signed = toUtf8(`${header}.${claims}`);
    if (!(await crypto.subtle.verify(algorithm, key, bytes, signed))) return undefined;
  } catch {
    return undefined;
  }
  const { id, exp, origin, isScam } = read(claims) ?? {};
  const isUsable = id === hashOf(toUtf8(message)) && typeof exp === 'number' && exp * 1000 > now;
  if (!isUsable || typeof origin !== 'string' || !URL.canParse(origin)) return undefined;
  return { origin: new URL(origin).origin, isScam: isScam === true };
}

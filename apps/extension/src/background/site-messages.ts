import { readPermit, readSignedPayment } from '@kiwi-wallet/blockchain-sdk';
import type { Address, Hex } from '@kiwi-wallet/shared-types';
import { readTypedData, type TypedData, type TypedDataField } from '@kiwi-wallet/wallet-core';

import type { AskerView, SiteCaution, SiteWish } from '../protocol.ts';

type MessageWish = Extract<SiteWish, { kind: 'message' }>;
type TypedDataWish = Extract<SiteWish, { kind: 'typed-data' }>;

export const toBytes = (message: Hex): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(message.slice(2).match(/../g) ?? [], (digits) => parseInt(digits, 16));

/** Line breaks and tabs are the only invisible characters that a text needs. */
const HARMLESS = '\n\r\t';
/** The invisible character that joins several pictures into one, as in a family. */
const JOINED_PICTURES =
  /(?<=[\p{Extended_Pictographic}\p{EMod}\u{fe0f}])\u{200d}(?=\p{Extended_Pictographic})/gu;

/**
 * Writes out characters that nobody would see, or that turn the text around them. Otherwise the user could read
 * something else than they sign. Pictures keep their joints.
 */
export function showHidden(text: string): string {
  return text
    .split(JOINED_PICTURES)
    .map((part) =>
      part.replace(/\p{C}/gu, (hidden) =>
        HARMLESS.includes(hidden)
          ? hidden
          : `[U+${(hidden.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}]`,
      ),
    )
    .join('\u{200d}');
}

/** What a message says, and what is wrong with it. */
export function describeMessage(bytes: Hex, asker: AskerView, account: Address): MessageWish {
  const text = readText(toBytes(bytes));
  if (text === null) {
    const cautions = [{ kind: 'unreadable', isDangerous: true }] as const;
    return { kind: 'message', text, bytes, cautions };
  }
  const shown = showHidden(text);
  const cautions: SiteCaution[] = [...checkSignIn(text, asker, account)];
  if (shown !== text) cautions.push({ kind: 'hidden-characters', isDangerous: false });
  return { kind: 'message', text: shown, bytes, cautions };
}

/** `null` if it is no text. A hash of something else looks like this, for example. */
function readText(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    // Texts do not have these, but data that is accidentally valid does.
    return Array.from(text).some((letter) => letter < ' ' && !HARMLESS.includes(letter))
      ? null
      : text;
  } catch {
    return null;
  }
}

/** The beginning of a message that signs the user in to a website, as in EIP-4361. */
const SIGN_IN =
  /^(?:[a-z][a-z0-9+.-]*:\/\/)?(\S+) wants you to sign in with your Ethereum account:\s+(0x[0-9a-f]{40})\b/i;

/**
 * A website could show the user the sign-in message of another one, and then use the signature there. The message
 * names the website it is for, and the browser says who is really asking. About an app outside the browser, nobody can
 * say that. Even if it names the same website, it could be anybody.
 */
function checkSignIn(text: string, asker: AskerView, account: Address): SiteCaution[] {
  const [, domain, address] = SIGN_IN.exec(text) ?? [];
  if (domain === undefined || address === undefined) return [];
  const cautions: SiteCaution[] = [];
  const isOther = asker.origin === null || domain.toLowerCase() !== new URL(asker.origin).host;
  if (isOther || asker.kind === 'app') {
    const kind = isOther ? 'other-site' : 'unproven-site';
    cautions.push({ kind, isDangerous: true, of: showHidden(domain) });
  }
  if (address.toLowerCase() !== account.toLowerCase()) {
    cautions.push({ kind: 'other-account', isDangerous: true });
  }
  return cautions;
}

/** What typed data says. wallet-core reads it, so that a screen shows exactly what the signature covers. */
export function describeTypedData(input: TypedData, chainId: number): TypedDataWish {
  const { data, domain, message } = readTypedData(input, chainId);
  const purpose = readSignedPayment(data) ? 'payment' : readPermit(data) ? 'permit' : 'unknown';
  const cautions: SiteCaution[] = [];
  if (purpose === 'unknown') cautions.push({ kind: 'unknown-purpose', isDangerous: false });
  if (!('chainId' in data.domain)) cautions.push({ kind: 'every-network', isDangerous: false });
  const [shownDomain, shownMessage] = [domain, message].map(showFields);
  if (JSON.stringify([domain, message]) !== JSON.stringify([shownDomain, shownMessage])) {
    cautions.push({ kind: 'hidden-characters', isDangerous: false });
  }
  return {
    kind: 'typed-data',
    title: data.primaryType,
    domain: shownDomain ?? [],
    message: shownMessage ?? [],
    purpose,
    cautions,
  };
}

const showFields = (fields: readonly TypedDataField[]): TypedDataField[] =>
  fields.map((field) => ({
    ...field,
    value: typeof field.value === 'string' ? showHidden(field.value) : showFields(field.value),
  }));

/** Letters of other alphabets can look like Latin ones, so a name with them may be an imitation of another website. */
export function checkName(origin: string): SiteCaution[] {
  const { hostname } = new URL(origin);
  return hostname.split('.').some((part) => part.startsWith('xn--'))
    ? [{ kind: 'foreign-letters', isDangerous: false }]
    : [];
}

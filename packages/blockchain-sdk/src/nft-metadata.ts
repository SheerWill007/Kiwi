import { cleanText } from './tokens.ts';

// What NFTs say about themselves. Whoever made one can write anything, so all of it becomes plain text of a sensible
// length. Pictures are not part of this, and neither is anything that would have to be loaded from somewhere.

export interface Trait {
  readonly name: string;
  readonly value: string;
}

export interface OwnWords {
  readonly name: string;
  readonly description: string;
  readonly traits: readonly Trait[];
}

export const MAX_NFT_NAME = 80;
const MAX_DESCRIPTION = 1000;
const MAX_TRAITS = 50;
const MAX_TRAIT_NAME = 40;
const MAX_TRAIT_VALUE = 80;
/** Far more than words need. The rest is usually a drawing. */
const MAX_CONTENTS = 500_000;

/** Turns whatever stands in the metadata of an NFT into words that can be shown. */
export function readWords(value: unknown): OwnWords {
  const { name, description, attributes, traits } = asObject(value);
  return {
    name: toText(name, MAX_NFT_NAME),
    description: toText(description, MAX_DESCRIPTION),
    traits: asList(attributes ?? traits)
      .slice(0, MAX_TRAITS)
      .flatMap((item) => {
        const trait = asObject(item);
        const read = {
          name: toText(trait['trait_type'] ?? trait['name'], MAX_TRAIT_NAME),
          value: toText(trait['value'], MAX_TRAIT_VALUE),
        };
        return read.value === '' ? [] : [read];
      }),
  };
}

const asObject = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

const asList = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/** Numbers and yes or no are words as well. Everything else is none. */
function toText(value: unknown, most: number): string {
  const isWord = ['string', 'number', 'boolean'].includes(typeof value);
  // Cut before cleaning, because somebody could hide a million invisible characters in there.
  return isWord ? cleanText(String(value).slice(0, most * 4), most) : '';
}

/** Its beginning, with everything between the type and the contents. */
const DATA = /^data:application\/json((?:;[\w=-]+)*),/i;

/** Reads metadata that is inside the contract. An address to look it up somewhere else is `undefined`. */
export function readOwnWords(address: string): OwnWords | undefined {
  const [start, details = ''] = DATA.exec(address.slice(0, 100)) ?? [];
  if (start === undefined || address.length > MAX_CONTENTS) return undefined;
  const isBase64 = details.toLowerCase().endsWith(';base64');
  const contents = address.slice(start.length);
  try {
    const words = readWords(JSON.parse(isBase64 ? decodeBase64(contents) : decodePlain(contents)));
    return words.name || words.description || words.traits.length > 0 ? words : undefined;
  } catch {
    return undefined;
  }
}

const decodeBase64 = (text: string) =>
  new TextDecoder().decode(Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0)));

/** Some encode it like an address, and others write it down as it is. */
function decodePlain(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Dots of other alphabets, which browsers take for one. */
const DOTS = /[\u2024\u3002\uff0e\uff61]/g;
/** Some leave the dot out, and everybody still knows what they mean. */
const MISSING_DOT = /(?<=[\p{L}\p{N}-]) (?=(?:com|io|net|org|xyz)(?![\p{L}\p{N}]|\.\p{L}))/giu;
/** What stands around a word and is never part of a web address. */
const BETWEEN = /([\s()[\]{}<>"“”„'‘’«»,;!|*]+)/u;
/** How a web address ends. Anything but a letter or a digit can follow right after it. */
const ENDING = /^(\p{L}{2,24})(?![\p{L}\p{N}])/u;
/** Names on a blockchain end like this. They look like a web address, but nobody can visit them. */
const NAMES = ['arb', 'base', 'bnb', 'crypto', 'eth', 'lens', 'nft', 'wei'];

/** Whether a browser would take a word for a web address. */
const isWebAddress = (word: string): boolean =>
  /:\/\/|www\./i.test(word) ||
  word.split(/[/?#:]|\.{2,}/).some((part) => {
    const [, ...rest] = part.split('.').filter((label) => label !== '');
    const endings = rest.flatMap((label) => ENDING.exec(label)?.[1] ?? []);
    const last = endings.at(-1)?.toLowerCase();
    return last !== undefined && !NAMES.includes(last);
  });

/**
 * Takes web addresses out of a name. Scammers send NFTs that are called "Visit … to claim your reward". This finds the
 * usual ways to write one, and not every trick, so it does not replace the warning next to it. It looks at every word
 * once, because a single long pattern would take forever for texts that are made for that.
 */
export const hideWebAddresses = (text: string): string =>
  text
    .replace(DOTS, '.')
    .replace(MISSING_DOT, '.')
    .split(BETWEEN)
    .map((word) => (isWebAddress(word) ? '(web address)' : word))
    .join('');

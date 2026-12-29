import type { NftView } from '../protocol.ts';
import { send } from './client.ts';

/** The rest waits here and not at the server, where the wallet would give up on them after a while. */
const MOST_AT_ONCE = 6;
/** Enough for a long gallery. The oldest go first. */
const MOST_KEPT = 300;

let running = 0;
const waiting: (() => void)[] = [];

/** What was asked for last goes first, because that is what the user looks at now. */
async function inLine<T>(action: () => Promise<T>): Promise<T> {
  if (running < MOST_AT_ONCE) running += 1;
  else {
    await new Promise<void>((resolve) => {
      waiting.push(resolve);
    });
  }
  try {
    return await action();
  } finally {
    // Whoever is next takes over the place.
    const next = waiting.pop();
    if (next) next();
    else running -= 1;
  }
}

/** They stay as small as they came. Only what is on the screen gets unpacked. */
const kept = new Map<string, Promise<Blob | null>>();

/**
 * The picture of an NFT, or `null` if there is none that can be shown. `place` is the account and the network that
 * it was asked for. The server has drawn it again, so it is nothing but pixels, and always a JPEG.
 */
export function loadPicture(
  place: string,
  { contract, id }: Pick<NftView, 'contract' | 'id'>,
  isLarge: boolean,
): Promise<Blob | null> {
  const key = [place, contract, id, String(isLarge)].join(' ');
  const known = kept.get(key);
  if (known) return known;
  const picture = inLine(() => send('getNftPicture', { contract, id, isLarge })).then((text) =>
    text === null ? null : new Blob([decode(text)], { type: 'image/jpeg' }),
  );
  kept.set(key, picture);
  for (const oldest of kept.keys()) {
    if (kept.size <= MOST_KEPT) break;
    kept.delete(oldest);
  }
  // A server that did not answer gets another chance.
  picture.catch(() => kept.delete(key));
  return picture;
}

/** Once the wallet is locked, nobody may find out here what is in it. */
export function forgetPictures(): void {
  kept.clear();
}

const decode = (text: string) => Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0));

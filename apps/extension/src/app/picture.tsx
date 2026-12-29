import { cn, ItemPattern } from '@kiwi-wallet/ui';
import { useEffect, useRef, useState } from 'react';

import type { NftView } from '../protocol.ts';
import { usePlace } from './answers.ts';
import { keyOf, nameItem } from './nfts.ts';
import { loadPicture } from './pictures.ts';

/** So that a picture is there by the time it comes into view. */
const AHEAD = '300px';

/**
 * The picture of an NFT, painted pixel by pixel onto a canvas. Nothing here is an address that a browser would open, so
 * the policy of the page can go on to forbid pictures from anywhere else. Without a picture, a pattern takes its place.
 */
export function Picture({
  nft,
  isLarge = false,
}: {
  readonly nft: NftView;
  readonly isLarge?: boolean;
}) {
  const place = usePlace();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<'waiting' | 'painted' | 'missing'>('waiting');
  const { contract, id, hasPicture } = nft;
  const isMissing = !hasPicture || state === 'missing';

  useEffect(() => {
    const surface = canvas.current;
    if (!surface) return;
    let isCurrent = true;
    const paint = async () => {
      const file = await loadPicture(place, { contract, id }, isLarge);
      if (!file) throw new Error('There is no picture.');
      const picture = await createImageBitmap(file);
      if (isCurrent) {
        surface.width = picture.width;
        surface.height = picture.height;
        surface.getContext('2d')?.drawImage(picture, 0, 0);
        setState('painted');
      }
      picture.close();
    };
    const watcher = new IntersectionObserver(
      (entries) => {
        if (!entries.some(({ isIntersecting }) => isIntersecting)) return;
        watcher.disconnect();
        paint().catch(() => {
          if (isCurrent) setState('missing');
        });
      },
      { rootMargin: AHEAD },
    );
    watcher.observe(surface);
    return () => {
      isCurrent = false;
      watcher.disconnect();
    };
    // A later page of the gallery can know a picture that the first one did not.
  }, [place, contract, id, isLarge, hasPicture]);

  return (
    <>
      <span className="block aspect-square overflow-hidden rounded-sm bg-panel">
        {isMissing ? (
          <ItemPattern text={keyOf(nft)} className="size-full" />
        ) : (
          <canvas
            ref={canvas}
            // In the gallery, its name is right next to it.
            {...(isLarge
              ? { role: 'img', 'aria-label': `Picture of ${nameItem(nft)}` }
              : { 'aria-hidden': true })}
            className={cn(
              'size-full object-contain transition-opacity duration-200',
              state === 'waiting' && 'opacity-0',
            )}
          />
        )}
      </span>
      {isLarge && isMissing && (
        <span className="text-sm text-moss">
          This is only a pattern. Kiwi has no safe copy of the picture.
        </span>
      )}
    </>
  );
}

import { cn } from './cn.ts';
import { Seed, SEEDS } from './SeedRing.tsx';

const LENGTHS = [8, 13, 18, 23] as const;
/** The two greens of the logo and two neutrals. Not amber, which means risk. */
const COLORS = ['text-kiwi', 'text-kiwi/45', 'text-chalk', 'text-edge'] as const;

/**
 * A ring that belongs to one address. Each of the first twelve bytes decides one seed. Two addresses that
 * share their first and last digits, as in address poisoning, still get rings that look different.
 */
export function AccountRing({ address, className }: { address: string; className?: string }) {
  const seeds = Array.from({ length: SEEDS }, (_, at) => {
    const byte = Number.parseInt(address.slice(2 + at * 3, 4 + at * 3), 16);
    return { length: LENGTHS[byte % 4] ?? 8, color: COLORS[(byte >> 2) % 4] ?? 'text-kiwi' };
  });
  return (
    <svg viewBox="0 0 100 100" aria-hidden="true" className={cn('shrink-0', className)}>
      {seeds.map(({ length, color }, at) => (
        <Seed key={at} at={at} length={length} className={color} />
      ))}
    </svg>
  );
}

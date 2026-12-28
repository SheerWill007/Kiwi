import { cn } from './cn.ts';

/** One leaning blade, like the two in the logo, at the top of a circle in a 100 by 100 square. */
export const SEEDS = 12;
const seedPath = (length: number) => {
  const top = 26 - length;
  const lean = length * 0.3;
  return `M${String(46 - lean / 2)} 26 l${String(lean)} ${String(top - 26)} h8 l${String(-lean)} ${String(26 - top)} z`;
};

interface SeedProps {
  readonly at: number;
  readonly length: number;
  readonly className: string;
}

export function Seed({ at, length, className }: SeedProps) {
  return (
    <path
      d={seedPath(length)}
      transform={`rotate(${String((360 / SEEDS) * at)} 50 50)`}
      fill="currentColor"
      className={className}
      style={{ '--seed': at } as React.CSSProperties}
    />
  );
}

interface SeedRingProps {
  /** How many seeds are lit, from 0 to 12. */
  readonly lit?: number;
  /** Lights them one after another, for as long as something is going on. */
  readonly isBusy?: boolean;
  readonly className?: string;
}

/**
 * Twelve seeds, like the words behind a wallet, in a kiwi cut open. Decoration only: whatever it shows is
 * also written next to it.
 */
export function SeedRing({ lit = 0, isBusy = false, className }: SeedRingProps) {
  return (
    <svg
      viewBox="0 0 100 100"
      aria-hidden="true"
      data-busy={isBusy || undefined}
      className={cn('seed-ring text-line', className)}
    >
      {Array.from({ length: SEEDS }, (_, at) => (
        <Seed
          key={at}
          at={at}
          length={22}
          className={cn('transition-colors duration-500', at < lit && 'text-kiwi')}
        />
      ))}
    </svg>
  );
}

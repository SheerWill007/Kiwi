import { cn } from '@kiwi-wallet/ui';

import type { usePrices } from './answers.ts';
import { dollars, worth } from './numbers.ts';

interface ValueProps {
  readonly prices: ReturnType<typeof usePrices>;
  readonly amount: string;
  /** The address of the token, or `null` for the currency of the network. */
  readonly token: string | null;
  readonly isFee?: boolean;
  readonly className?: string;
}

/** What an amount is worth in US dollars. Nothing at all without a server that knows prices. */
export function Value({ prices, amount, token, isFee = false, className }: ValueProps) {
  if (prices === 'off') return null;
  const price = prices === 'loading' ? undefined : prices[token ?? ''];
  const text =
    price === undefined
      ? 'Price unavailable'
      : dollars(worth(amount, price), isFee ? 'ceil' : 'floor');
  return (
    <span className={cn('block text-sm text-moss', className)}>
      {prices === 'loading' ? '…' : text}
    </span>
  );
}

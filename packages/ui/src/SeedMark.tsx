import { cn } from './cn.ts';

/** A single seed, lit for whatever is on. Decoration only: the text next to it says the same. */
export const SeedMark = ({ className }: { readonly className?: string }) => (
  <svg viewBox="0 0 11 20" aria-hidden="true" className={cn('shrink-0', className)}>
    <path d="M6.2 0H11L4.8 20H0z" fill="currentColor" />
  </svg>
);

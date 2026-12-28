interface MarkProps {
  className?: string;
}

/** The Kiwi symbol: two leaning blades. */
export function KiwiMark({ className = '' }: MarkProps) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path d="M9.5 2h5L8 22H3z" fill="currentColor" />
      <path d="M17 2h4l-6.5 20h-4z" fill="currentColor" opacity="0.55" />
    </svg>
  );
}

/** `isShort` leaves the name out, where there is no room for it. */
export function Logo({ isShort = false }: { readonly isShort?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2 text-lg tracking-tight">
      <KiwiMark className="size-5 text-kiwi" />
      {!isShort && (
        <span>
          <span className="font-bold">kiwi</span> <span className="text-moss">wallet</span>
        </span>
      )}
    </span>
  );
}

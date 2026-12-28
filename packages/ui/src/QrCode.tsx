import encodeQR from 'qr';

import { cn } from './cn.ts';

interface QrCodeProps {
  readonly text: string;
  /** What it is for, because it cannot be read by people. */
  readonly label: string;
  readonly className?: string;
}

/** Dark on light with a light border, because many cameras do not find it the other way round. */
export function QrCode({ text, label, className }: QrCodeProps) {
  const rows = encodeQR(text, 'raw', { ecc: 'medium', border: 3 });
  const size = String(rows.length);
  const path = rows
    .flatMap((row, y) =>
      row.map((isDark, x) => (isDark ? `M${String(x)} ${String(y)}h1v1h-1z` : '')),
    )
    .join('');
  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
      className={cn('bg-chalk text-ink', className)}
    >
      <path d={path} fill="currentColor" />
    </svg>
  );
}

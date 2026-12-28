import { TriangleAlertIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { cn } from '../cn.ts';

interface NoticeProps {
  /** `alert` is read out as soon as it appears, so it is for something that just went wrong. */
  readonly role?: 'alert' | 'note';
  readonly className?: string;
  readonly children: ReactNode;
}

/** Something that could cost the user money, or a mistake. Amber is used for nothing else. */
export function Notice({ role = 'note', className, children }: NoticeProps) {
  return (
    <div
      role={role}
      className={cn(
        'flex gap-3 border-l-2 border-amber bg-panel py-3 pr-4 pl-3.5 text-sm leading-relaxed',
        className,
      )}
    >
      <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-amber" aria-hidden="true" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox';
import { CheckIcon, ChevronDownIcon, EyeIcon, EyeOffIcon } from 'lucide-react';
import { type ComponentProps, type ReactNode, useState } from 'react';

import { cn } from '../cn.ts';

const box =
  'w-full min-w-0 rounded-sm border border-edge bg-panel px-3.5 py-2.5 text-chalk transition-colors duration-[120ms] hover:border-moss aria-invalid:border-amber';

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return <input className={cn(box, 'min-h-11', className)} {...props} />;
}

export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return (
    <textarea className={cn(box, 'min-h-28 resize-y leading-relaxed', className)} {...props} />
  );
}

/**
 * Hides what is typed, until the user asks to see it. While it can be seen, `autocomplete` has to be "off":
 * Chrome writes the text of any other field to disk, to restore the page after a crash.
 */
export function PasswordInput({
  className,
  autoComplete = 'off',
  ...props
}: Omit<ComponentProps<'input'>, 'type'>) {
  const [isShown, setShown] = useState(false);
  const Icon = isShown ? EyeOffIcon : EyeIcon;
  return (
    <span className="relative block">
      <Input
        type={isShown ? 'text' : 'password'}
        autoComplete={isShown ? 'off' : autoComplete}
        className={cn('pr-12', className)}
        {...props}
      />
      <button
        type="button"
        aria-pressed={isShown}
        aria-label="Show what I typed"
        onClick={() => {
          setShown(!isShown);
        }}
        className="absolute inset-y-0 right-0 grid w-11 cursor-pointer place-items-center text-moss hover:text-chalk"
      >
        <Icon className="size-4" />
      </button>
    </span>
  );
}

export function Select({ className, ...props }: ComponentProps<'select'>) {
  return (
    <span className="relative inline-block">
      <select
        className={cn(box, 'min-h-11 cursor-pointer appearance-none pr-10', className)}
        {...props}
      />
      <ChevronDownIcon className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-moss" />
    </span>
  );
}

interface CheckboxProps extends Omit<BaseCheckbox.Root.Props, 'className'> {
  readonly label: ReactNode;
  readonly hint?: ReactNode;
  readonly className?: string;
}

/** A checkbox with its text. Clicking anywhere on the row toggles it. */
export function Checkbox({ label, hint, className, ...props }: CheckboxProps) {
  return (
    <label
      className={cn(
        'group flex cursor-pointer items-start gap-3 py-1 has-data-disabled:cursor-default',
        className,
      )}
    >
      <BaseCheckbox.Root
        className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-[3px] border border-edge bg-panel text-ink transition-colors duration-[120ms] group-hover:border-moss data-checked:border-kiwi data-checked:bg-kiwi data-disabled:opacity-60"
        {...props}
      >
        <BaseCheckbox.Indicator>
          <CheckIcon className="size-4" strokeWidth={3} />
        </BaseCheckbox.Indicator>
      </BaseCheckbox.Root>
      <span className="min-w-0 flex-1">
        {label}
        {hint !== undefined && <span className="mt-0.5 block text-sm text-moss">{hint}</span>}
      </span>
    </label>
  );
}

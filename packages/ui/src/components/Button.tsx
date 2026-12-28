import { Button as BaseButton } from '@base-ui/react/button';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '../cn.ts';

export const buttonVariants = cva(
  'inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-sm text-center font-medium transition-colors duration-[120ms] aria-disabled:cursor-progress [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        /** The one next step on a screen. */
        primary: 'bg-kiwi text-ink hover:bg-chalk aria-disabled:bg-line aria-disabled:text-chalk',
        secondary: 'border border-edge text-chalk hover:border-chalk',
        quiet: 'text-moss hover:text-chalk',
        /** For what cannot be undone. */
        risk: 'border border-amber text-amber hover:bg-amber hover:text-ink aria-disabled:bg-transparent aria-disabled:text-amber',
      },
      size: {
        normal: 'min-h-11 px-5 py-2.5',
        small: 'min-h-9 px-3 py-1.5 text-sm',
        icon: 'size-9',
      },
    },
    defaultVariants: { variant: 'primary', size: 'normal' },
  },
);

type ButtonProps = Omit<BaseButton.Props, 'className'> &
  VariantProps<typeof buttonVariants> & { className?: string };

export function Button({ variant, size, className, ...props }: ButtonProps) {
  return <BaseButton className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}

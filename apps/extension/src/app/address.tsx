import { Button, cn } from '@kiwi-wallet/ui';
import { CheckIcon, CopyIcon } from 'lucide-react';
import { type ComponentProps, useEffect, useState } from 'react';

/** Both ends of an address. Six digits each, because four are easy to imitate. */
export const shortAddress = (address: string) => `${address.slice(0, 8)}…${address.slice(-6)}`;

interface ExactProps {
  readonly text: string;
  /** How many groups fit on a line. The width follows from it, so that lines are equally long. */
  readonly perLine: 4 | 5;
}

/**
 * An address or a key that has to be compared by eye, in groups of four. The gaps are only drawn, so copying
 * the text gives it without them.
 */
export function Exact({ text, perLine }: ExactProps) {
  return (
    <p
      className={cn(
        'pl-[2.75ch] indent-[-2.75ch] font-mono leading-relaxed',
        perLine === 5 ? 'w-[27ch]' : 'w-[22.25ch]',
      )}
    >
      <span className="mr-[0.75ch] text-moss">0x</span>
      {(text.slice(2).match(/.{1,4}/g) ?? []).map((group, at) => (
        <span key={at} className="mr-[0.75ch] inline-block indent-0">
          {group}
        </span>
      ))}
    </p>
  );
}

interface CopyProps extends Omit<ComponentProps<typeof Button>, 'onClick'> {
  readonly text: string;
}

export function CopyButton({ text, children, ...props }: CopyProps) {
  const [result, setResult] = useState<'Copied' | 'Not copied'>();

  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => {
      setResult(undefined);
    }, 2000);
    return () => {
      clearTimeout(timer);
    };
  }, [result]);

  const Icon = result === 'Copied' ? CheckIcon : CopyIcon;
  return (
    <Button
      variant="secondary"
      size="small"
      onClick={() => {
        navigator.clipboard.writeText(text).then(
          () => {
            setResult('Copied');
          },
          () => {
            setResult('Not copied');
          },
        );
      }}
      {...props}
    >
      <Icon aria-hidden="true" />
      <span aria-live="polite">{result ?? children}</span>
    </Button>
  );
}

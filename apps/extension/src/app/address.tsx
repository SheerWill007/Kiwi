import { Button } from '@kiwi-wallet/ui';
import { CheckIcon, CopyIcon } from 'lucide-react';
import { type ComponentProps, useEffect, useState } from 'react';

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

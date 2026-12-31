import { Button, Notice } from '@kiwi-wallet/ui';
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  type SubmitEvent,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';

import type { ErrorCode } from '../protocol.ts';
import { RequestError } from './client.ts';
import { useWallet } from './wallet.ts';

/** A mistake in one field, found before anything is sent. */
export class FieldError extends Error {
  readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.field = field;
  }
}

/** The field that each kind of error is about. Without such a field, the error is shown above the button. */
const FIELD_OF: Partial<Record<ErrorCode, string>> = {
  'account-exists': 'privateKey',
  'account-name': 'name',
  amount: 'amount',
  'app-link': 'link',
  'app-link-old': 'link',
  'network-exists': 'server',
  'network-name': 'name',
  'network-symbol': 'symbol',
  nft: 'contract',
  'nft-id': 'id',
  'no-server': 'server',
  'not-enough': 'amount',
  'not-enough-for-fee': 'amount',
  'password-too-short': 'newPassword',
  'phrase-checksum': 'phrase',
  'phrase-length': 'phrase',
  'phrase-word': 'phrase',
  'private-key': 'privateKey',
  recipient: 'to',
  'server-address': 'server',
  'server-chain': 'server',
  'services-offline': 'server',
  'services-refused': 'server',
  'vault-damaged': 'backup',
  'vault-unreadable': 'backup',
  'vault-version': 'backup',
  'wrong-password': 'password',
};

interface Problem {
  readonly field: string | undefined;
  readonly message: string;
}

const FormContext = createContext<{ isBusy: boolean; problem: Problem | undefined }>({
  isBusy: false,
  problem: undefined,
});

/** The error of one field, if it has one. */
export function useFieldError(name: string): string | undefined {
  const { problem } = useContext(FormContext);
  return problem?.field === name ? problem.message : undefined;
}

interface FormProps {
  /** Gets a function that reads the text of a field. What it throws is shown to the user. */
  readonly onSubmit: (field: (name: string) => string, form: HTMLFormElement) => Promise<void>;
  readonly className?: string;
  readonly children: ReactNode;
}

/**
 * Sends a form, shows that it is being worked on, and puts an error next to the field it belongs to. The
 * fields keep their own text, so passwords and phrases do not pass through the state of the app.
 */
export function Form({ onSubmit, className, children }: FormProps) {
  const form = useRef<HTMLFormElement>(null);
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>();

  useEffect(() => {
    const control = problem?.field && form.current?.elements.namedItem(problem.field);
    if (control instanceof HTMLElement) control.focus();
  }, [problem]);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isBusy) return;
    const { currentTarget } = event;
    const data = new FormData(currentTarget);
    const read = (name: string) => {
      const value = data.get(name);
      return typeof value === 'string' ? value : '';
    };

    setBusy(true);
    setProblem(undefined);
    useWallet.setState({ isBusy: true });
    try {
      await onSubmit(read, currentTarget);
    } catch (error) {
      setProblem(toProblem(error, currentTarget));
    } finally {
      setBusy(false);
      useWallet.setState({ isBusy: false });
    }
  }

  return (
    <form
      ref={form}
      noValidate
      onSubmit={(event) => void submit(event)}
      className={className ?? 'flex flex-1 flex-col gap-6'}
    >
      <FormContext value={{ isBusy, problem }}>
        {children}
        {problem && problem.field === undefined && <Notice role="alert">{problem.message}</Notice>}
      </FormContext>
    </form>
  );
}

function toProblem(error: unknown, form: HTMLFormElement): Problem {
  const message = error instanceof Error ? error.message : 'Something went wrong.';
  const field =
    error instanceof FieldError
      ? error.field
      : error instanceof RequestError
        ? FIELD_OF[error.code]
        : undefined;
  const exists = field !== undefined && form.elements.namedItem(field) !== null;
  return { message, field: exists ? field : undefined };
}

interface SubmitProps extends ComponentProps<typeof Button> {
  /** Replaces the text while the form is being worked on. */
  readonly busy: string;
}

/** Stays focusable while it works, so that keyboard users do not lose their place. */
export function Submit({ busy, children, ...props }: SubmitProps) {
  const { isBusy } = useContext(FormContext);
  return (
    <Button type="submit" aria-disabled={isBusy || undefined} {...props}>
      <span aria-live="polite">{isBusy ? busy : children}</span>
    </Button>
  );
}

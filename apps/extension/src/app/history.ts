import { useState } from 'react';

import type { ActivityEntry, PaymentsView, PaymentView } from '../protocol.ts';
import { useActivity, useAnswer, usePlace } from './answers.ts';
import { send } from './client.ts';
import { useOpenWallet } from './wallet.ts';

const PAYMENTS_EVERY = 30_000;

/** Something that happened, in the words of this wallet or of the optional server. */
export type HistoryItem =
  | { readonly entry: ActivityEntry; readonly position: number; readonly time: number }
  | {
      readonly payment: PaymentView;
      /** Stays the same when newer payments arrive. */
      readonly key: string;
      readonly time: number;
    };

/** Puts what Kiwi sent and what the server has found into one list, the newest first. */
export function mergeHistory(
  entries: readonly ActivityEntry[],
  pages: readonly PaymentsView[],
  account: string,
): HistoryItem[] {
  const payments = pages.flatMap((page) => page.payments);
  // Kiwi knows more about its own transactions than the server, so these come from here.
  const isKnown = ({ hash, isIncoming }: PaymentView) =>
    entries.some((entry) => entry.hash === hash && (!isIncoming || entry.recipient === account));
  const same = new Map<string, number>();
  const keyOf = ({ hash, block, token, other, amount }: PaymentView) => {
    // A contract pays without a transaction, and one transaction can pay the same amount twice.
    const key = [hash, block, token?.address, other, amount].join(' ');
    const count = same.get(key) ?? 0;
    same.set(key, count + 1);
    return `${key} ${String(count)}`;
  };
  // As long as there are older payments, the list ends where they would begin.
  const end = pages.at(-1)?.next ? (payments.at(-1)?.time ?? 0) : 0;
  return [
    ...entries.map((entry, at) => ({ entry, position: at + 1, time: entry.sentAt })),
    ...payments
      .filter((payment) => !isKnown(payment))
      .map((payment) => ({ payment, key: keyOf(payment), time: payment.time })),
  ]
    .filter(({ time }) => time >= end)
    .sort((one, other) => other.time - one.time);
}

interface History {
  /** Absent until Kiwi knows what it has sent. */
  readonly items: readonly HistoryItem[] | undefined;
  /** Since when no payment is missing. Absent without a server, `null` if it does not look after this network. */
  readonly since: number | null | undefined;
  /** Whether the server does not answer, so that payments may be missing. */
  readonly hasFailed: boolean;
  /** Loads older payments, if there are any. */
  readonly loadOlder: (() => Promise<void>) | undefined;
}

export function useHistory(): History {
  const { selected, services } = useOpenWallet();
  const { entries } = useActivity();
  const place = usePlace();
  /** Everything that was loaded since the user asked for older payments. Until then, the list keeps itself up to date. */
  const [kept, setKept] = useState<{ place: string; pages: readonly PaymentsView[] }>();
  const older = kept?.place === place ? kept.pages : undefined;
  const isConnected = services?.isConnected ?? false;
  const { answer, hasFailed } = useAnswer(
    'getPayments',
    { before: '' },
    { every: PAYMENTS_EVERY, followsWallet: true, isOn: isConnected && !older },
  );

  const pages = older ?? (answer ? [answer] : []);
  const next = pages.at(-1)?.next ?? null;
  return {
    items: entries && mergeHistory(entries, pages, selected),
    since: pages[0]?.since,
    hasFailed,
    loadOlder:
      next === null
        ? undefined
        : async () => {
            const page = await send('getPayments', { before: next });
            setKept({ place, pages: [...pages, page] });
          },
  };
}

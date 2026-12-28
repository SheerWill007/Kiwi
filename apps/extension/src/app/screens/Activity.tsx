import { AccountRing, buttonVariants, cn, Notice, SeedMark } from '@kiwi-wallet/ui';
import type { ReactNode } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';

import type { ActivityEntry, RefusalReason, SentStatus } from '../../protocol.ts';
import { CopyButton, Exact, shortAddress } from '../address.tsx';
import { useActivity } from '../answers.ts';
import { send } from '../client.ts';
import { Form, Submit } from '../Form.tsx';
import { Screen } from '../layout.tsx';
import { useNetwork } from '../network.tsx';
import { short } from '../numbers.ts';
import { useOpenWallet, useWallet } from '../wallet.ts';

const STATUS: Record<SentStatus, { text: string; className: string }> = {
  pending: { text: 'Waiting', className: 'animate-pulse text-chalk' },
  confirmed: { text: 'Confirmed', className: 'text-kiwi' },
  failed: { text: 'Failed', className: 'text-amber' },
  replaced: { text: 'Replaced', className: 'text-edge' },
  refused: { text: 'Not sent', className: 'text-amber' },
};

const titleOf = ({ kind, amount, symbol }: ActivityEntry) =>
  kind === 'cancel' ? 'Cancellation' : `${short(amount)} ${symbol}`;

const HAPPENED: Record<SentStatus, string> = {
  pending: 'Sending',
  confirmed: 'Sent',
  failed: 'Failed:',
  replaced: 'Replaced:',
  refused: 'Not sent:',
};

/** The name of an address, if it is one of the user's accounts. */
function useNameOf() {
  const { accounts } = useOpenWallet();
  return (address: string) => accounts.find((account) => account.address === address)?.name;
}

export function ActivityRow({
  entry,
  position,
}: {
  readonly entry: ActivityEntry;
  readonly position: number;
}) {
  const nameOf = useNameOf();
  const { kind, recipient, status, sentAt } = entry;
  const { text, className } = STATUS[status];
  return (
    <li className="border-t border-line last:border-b">
      <Link
        to={`/activity/${String(position)}`}
        className="group -mx-3 flex items-center gap-3.5 rounded-sm px-3 py-2.5 transition-colors duration-[120ms] hover:bg-panel"
      >
        <SeedMark className={cn('h-4', className)} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium group-hover:text-kiwi">{titleOf(entry)}</span>
          <span className="block truncate text-sm text-moss">
            {kind === 'cancel' ? 'Of a waiting transfer' : 'To '}
            {kind !== 'cancel' && (nameOf(recipient) ?? shortAddress(recipient))}
          </span>
        </span>
        <span className="text-right text-sm">
          <span className="block">{text}</span>
          <span className="block text-moss">{new Date(sentAt).toLocaleDateString('en-GB')}</span>
        </span>
      </Link>
    </li>
  );
}

export function Activity() {
  const { entries } = useActivity();
  const { name } = useNetwork();
  return (
    <Screen
      title="Activity"
      back="/"
      intro={`What you sent with Kiwi on ${name}. Incoming payments change your balance, but this build can’t list them yet.`}
    >
      {entries && entries.length > 0 ? (
        <ul>
          {entries.map((entry, at) => (
            <ActivityRow key={entry.hash} entry={entry} position={at + 1} />
          ))}
        </ul>
      ) : (
        <p className="text-moss">{entries ? 'Nothing yet.' : '…'}</p>
      )}
    </Screen>
  );
}

const REASONS: Record<RefusalReason, string> = {
  fee: 'The fee was too low for the network at that moment.',
  funds: 'There was not enough in the account for the amount and the fee.',
  other: 'The network gave no reason that Kiwi understands.',
};

/** Which entry is shown. A position and not the ID, because the browser history keeps this. */
export function ActivityDetails() {
  const { position = '' } = useParams();
  const { entries, latestBlock } = useActivity();
  if (!entries) return null;
  const entry = entries[Number(position) - 1];
  if (!entry) return <Navigate to="/activity" replace />;
  return <Details entry={entry} latestBlock={latestBlock} />;
}

function Details({
  entry,
  latestBlock,
}: {
  readonly entry: ActivityEntry;
  readonly latestBlock: number | undefined;
}) {
  const nameOf = useNameOf();
  const network = useNetwork();
  const { hash, kind, from, recipient, status, block, fee, reason, sentAt } = entry;
  return (
    <Screen
      title={
        kind === 'cancel' ? 'Cancellation' : `${HAPPENED[status]} ${entry.amount} ${entry.symbol}`
      }
      windowTitle="Transaction"
      back="/activity"
    >
      <p className="flex items-center gap-3" role="status">
        <SeedMark className={cn('h-5', STATUS[status].className)} />
        <span>{describeStatus(entry, latestBlock)}</span>
      </p>
      {status === 'failed' && (
        <Notice>
          The network tried this and it did not work. Only the fee was paid. The rest is still in
          your account.
        </Notice>
      )}
      {status === 'refused' && (
        <Notice>
          The network did not take this, so you paid nothing. {REASONS[reason ?? 'other']}
        </Notice>
      )}

      {kind === 'send' && <Person title="To" address={recipient} name={nameOf(recipient)} />}
      <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5">
        <Fact title="From">{nameOf(from) ?? shortAddress(from)}</Fact>
        <Fact title="Network">{network.name}</Fact>
        {fee !== null && (
          <Fact title="Fee paid">
            {fee} {network.symbol}
          </Fact>
        )}
        {block !== null && <Fact title="Block">{block.toLocaleString('en')}</Fact>}
        <Fact title="Sent">{new Date(sentAt).toLocaleString('en-GB')}</Fact>
      </dl>
      {status === 'pending' && <Replace hash={hash} canCancel={kind === 'send'} />}
      <CopyButton text={hash} className="self-start">
        Copy transaction ID
      </CopyButton>
    </Screen>
  );
}

function describeStatus({ status, block }: ActivityEntry, latestBlock: number | undefined): string {
  if (status === 'pending') return 'Waiting for a block. You can close Kiwi in the meantime.';
  if (status === 'replaced')
    return 'Another transaction took its place, so this one never happened.';
  if (status !== 'confirmed') return STATUS[status].text;
  const depth = latestBlock === undefined || block === null ? 0 : latestBlock - block + 1;
  if (depth < 1) return 'Confirmed';
  return depth === 1
    ? 'Confirmed in the latest block'
    : `Confirmed, ${depth.toLocaleString('en')} blocks deep`;
}

export const Fact = ({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) => (
  <>
    <dt className="text-moss">{title}</dt>
    <dd className="min-w-0 break-words">{children}</dd>
  </>
);

/** Somebody's address, complete, with its ring and the name of the account if it is the user's own. */
export const Person = ({
  title,
  address,
  name,
}: {
  readonly title: string;
  readonly address: string;
  readonly name: string | undefined;
}) => (
  <section aria-label={title} className="flex flex-col gap-2">
    <h2 className="text-moss">{title}</h2>
    <div className="flex items-start gap-4">
      <AccountRing address={address} className="size-12" />
      <div className="min-w-0">
        {name !== undefined && <p className="font-medium">{name}</p>}
        <Exact text={address} perLine={5} />
      </div>
    </div>
  </section>
);

/** A waiting transaction can be outbid by one with a higher fee: the same again, or one that does nothing. */
function Replace({ hash, canCancel }: { readonly hash: string; readonly canCancel: boolean }) {
  const navigate = useNavigate();
  const prepare = (kind: 'speed-up' | 'cancel') => async () => {
    useWallet.setState({ review: await send('prepareReplacement', { hash, kind }) });
    await navigate('/send/review');
  };
  return (
    <div className="flex flex-wrap items-start gap-3">
      <Form className="contents" onSubmit={prepare('speed-up')}>
        <Submit variant="secondary" size="small" busy="Checking…">
          Make it faster
        </Submit>
      </Form>
      {canCancel && (
        <Form className="contents" onSubmit={prepare('cancel')}>
          <Submit variant="quiet" size="small" busy="Checking…">
            Cancel it
          </Submit>
        </Form>
      )}
      <Link to="/" className={buttonVariants({ variant: 'quiet', size: 'small' })}>
        Done
      </Link>
    </div>
  );
}

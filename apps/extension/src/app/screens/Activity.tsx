import { buttonVariants, cn, Notice, SeedMark, shortAddress, shortAmount } from '@kiwi-wallet/ui';
import { Link, Navigate, useNavigate, useParams } from 'react-router';

import type { ActivityEntry, RefusalReason, SentStatus } from '../../protocol.ts';
import { CopyButton } from '../address.tsx';
import { useActivity } from '../answers.ts';
import { send } from '../client.ts';
import { Form, Submit } from '../Form.tsx';
import { Screen } from '../layout.tsx';
import { type HistoryItem, useHistory } from '../history.ts';
import { useNetwork } from '../network.tsx';
import { siteName } from '../sites.tsx';
import { useOpenWallet, useWallet } from '../wallet.ts';
import {
  CollectionFact,
  Fact,
  isNobody,
  ItemFacts,
  nameItems,
  nameObject,
  Person,
} from './parts.tsx';
import { PaymentRow } from './Payments.tsx';

const STATUS: Record<SentStatus, { text: string; className: string }> = {
  pending: { text: 'Waiting', className: 'animate-pulse text-chalk' },
  confirmed: { text: 'Confirmed', className: 'text-kiwi' },
  failed: { text: 'Failed', className: 'text-amber' },
  replaced: { text: 'Replaced', className: 'text-edge' },
  refused: { text: 'Not sent', className: 'text-amber' },
};

function titleOf(entry: ActivityEntry): string {
  const { kind, amount, symbol, item, site } = entry;
  switch (kind) {
    case 'send':
      return `${shortAmount(amount)} ${symbol}`;
    case 'send-item':
      return item ? nameItems(item) : 'NFT';
    case 'cancel':
      return 'Cancellation';
    case 'approve':
    case 'revoke':
      return `Permission for ${nameObject(entry)}`;
    case 'create':
      return 'New contract';
    case 'call':
      return site === null ? 'Contract' : siteName(site);
  }
}

/** What comes before the name or the address in a list. */
const WHOM: Record<Exclude<ActivityEntry['kind'], 'cancel'>, string> = {
  send: 'To ',
  'send-item': 'To ',
  revoke: 'Taken back from ',
  approve: 'Given to ',
  call: 'Contract ',
  create: 'At ',
};

/** The same above a complete address. */
const WHO: Record<Exclude<ActivityEntry['kind'], 'cancel'>, string> = {
  send: 'To',
  'send-item': 'To',
  revoke: 'Taken back from',
  approve: 'May spend it',
  call: 'The contract that did this',
  create: 'Where the contract is',
};

const ENDED = 'Nobody may take it any longer';

/** Who a transaction was about, in a few words. */
function describeWhom({ kind, recipient }: ActivityEntry, name: string | undefined): string {
  if (kind === 'cancel') return 'Of something that was waiting';
  if (isNobody(recipient)) return ENDED;
  return `${WHOM[kind]}${name ?? shortAddress(recipient)}`;
}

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
  const { recipient, status, sentAt } = entry;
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
            {describeWhom(entry, nameOf(recipient))}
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

/** What Kiwi sent, and what the optional server has found. */
export const History = ({ items }: { readonly items: readonly HistoryItem[] }) => (
  <ul>
    {items.map((item) =>
      'entry' in item ? (
        <ActivityRow key={item.entry.hash} entry={item.entry} position={item.position} />
      ) : (
        <PaymentRow key={item.key} payment={item.payment} />
      ),
    )}
  </ul>
);

/** Says what is in the list, and above all what is not. */
function introduce(network: string, isConnected: boolean, since: number | null | undefined) {
  const own = `What you sent with Kiwi on ${network}.`;
  if (!isConnected) {
    return `${own} Payments that arrive change your balance, but only the optional server can list them.`;
  }
  if (since === undefined) return own;
  if (since === null) return `${own} The server does not look after this network.`;
  const day = new Date(since).toLocaleDateString('en-GB');
  return `Everything on ${network} since ${day}. Before that, only what you sent with Kiwi.`;
}

export function Activity() {
  const { items, since, hasFailed, loadOlder } = useHistory();
  const { services } = useOpenWallet();
  const { name } = useNetwork();
  return (
    <Screen
      title="Activity"
      back="/"
      intro={introduce(name, services?.isConnected ?? false, since)}
    >
      {hasFailed && (
        <Notice>The server does not answer. Payments that arrived may be missing here.</Notice>
      )}
      {items && items.length > 0 ? (
        <History items={items} />
      ) : (
        <p className="text-moss">{items ? 'Nothing yet.' : '…'}</p>
      )}
      {loadOlder && (
        <Form className="flex flex-col items-start gap-3" onSubmit={loadOlder}>
          <Submit variant="secondary" size="small" busy="Loading…">
            Show older ones
          </Submit>
        </Form>
      )}
      {services === null && (
        <Link to="/services" className="self-start text-sm text-moss hover:text-chalk">
          About the optional server
        </Link>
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
  const { hash, kind, from, recipient, status, block, fee, reason, sentAt, site, isClaimed } =
    entry;
  const { item, collection } = entry;
  const isTransfer = kind === 'send' || kind === 'send-item';
  const what = kind === 'send' ? `${entry.amount} ${entry.symbol}` : titleOf(entry);
  return (
    <Screen
      title={isTransfer ? `${HAPPENED[status]} ${what}` : what}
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

      {isNobody(recipient) && <p>{ENDED}.</p>}
      {kind !== 'cancel' && !isNobody(recipient) && (
        <Person
          title={collection && kind === 'approve' ? 'May take everything in it' : WHO[kind]}
          address={recipient}
          name={nameOf(recipient)}
        />
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5">
        {item && <ItemFacts item={item} />}
        {collection && <CollectionFact {...collection} />}
        <Fact title="From">{nameOf(from) ?? shortAddress(from)}</Fact>
        <Fact title="Network">{network.name}</Fact>
        {site !== null && (
          <Fact title={isClaimed ? 'App, by its own words' : 'Website'}>{siteName(site)}</Fact>
        )}
        {(kind === 'call' || kind === 'create') && entry.amount !== '0' && (
          <Fact title="Sent along">
            {entry.amount} {entry.symbol}
          </Fact>
        )}
        {fee !== null && (
          <Fact title="Fee paid">
            {fee} {network.symbol}
          </Fact>
        )}
        {block !== null && <Fact title="Block">{block.toLocaleString('en')}</Fact>}
        <Fact title="Sent">{new Date(sentAt).toLocaleString('en-GB')}</Fact>
      </dl>
      {status === 'pending' && <Replace hash={hash} canCancel={kind !== 'cancel'} />}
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

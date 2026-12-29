import {
  AccountRing,
  Button,
  Checkbox,
  cn,
  Exact,
  Notice,
  SeedRing,
  shortAddress,
  shortAmount,
} from '@kiwi-wallet/ui';
import { CheckIcon } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useState } from 'react';

import type {
  ChangeView,
  GrantView,
  ItemView,
  SiteCaution,
  SiteRequestView,
  SiteReview,
  SiteWish,
  TypedDataField,
} from '../../protocol.ts';
import { useAnswer } from '../answers.ts';
import { Cautions } from '../cautions.tsx';
import { RequestError, send } from '../client.ts';
import { Form, Submit } from '../Form.tsx';
import { Screen } from '../layout.tsx';
import { hostOf } from '../network.tsx';
import { shortId } from '../nfts.ts';
import { about } from '../numbers.ts';
import { Site, siteName, useSettled } from '../sites.tsx';
import { request as ask, useOpenWallet } from '../wallet.ts';
import { Fact, Looking, Person } from './parts.tsx';

/** The window where the user decides what websites get. It shows one request after the other, and then closes. */
export function SiteRequests() {
  const { answer, hasFailed } = useAnswer('getSiteRequest', {}, { followsWallet: true });
  useEffect(() => {
    if (answer === null) window.close();
  }, [answer]);
  if (answer) return <Request key={answer.id} request={answer} />;
  if (!hasFailed) return <SeedRing isBusy className="m-auto size-24" />;
  return (
    <Screen title="Kiwi did not answer" intro="Close this window, and try it again on the website.">
      {null}
    </Screen>
  );
}

function Request({ request }: { readonly request: SiteRequestView }) {
  const { wish } = request;
  switch (wish.kind) {
    case 'connect':
      return <Connect request={request} cautions={wish.cautions} />;
    case 'message':
      return <Message request={request} wish={wish} />;
    case 'typed-data':
      return wish.isPermit ? (
        <Permit request={request} wish={wish} />
      ) : (
        <TypedData request={request} wish={wish} />
      );
    case 'transaction':
      return <SiteTransaction request={request} />;
    case 'switch-network':
      return <SwitchNetwork request={request} to={wish.to} />;
    case 'add-network':
      return <AddSiteNetwork request={request} network={wish.network} />;
  }
}

interface DecisionProps {
  readonly request: SiteRequestView;
  readonly title: string;
  readonly cautions?: readonly SiteCaution[];
  /** What the button for yes says. */
  readonly action: string;
  readonly busy: string;
  /** What the user says yes to. Absent while there is nothing that they could approve. */
  readonly choice: string | undefined;
  /** Runs if what was shown is out of date by now. */
  readonly onExpired?: () => void;
  readonly children: ReactNode;
}

/** The same for every request: who asks, what for, what to watch out for, and a yes and a no that are always there. */
function Decision(props: DecisionProps) {
  const { request, title, cautions = [], action, busy, choice, onExpired, children } = props;
  const { id, origin, more, isInsistent, network } = request;
  const nameOf = useNameOf();
  const isSettled = useSettled(choice === undefined ? undefined : `${id} ${choice}`);
  const isDangerous = cautions.some((caution) => caution.isDangerous);
  const reject = (isIgnored: boolean) => () => {
    ask('rejectSiteRequest', { id, isIgnored }).catch(() => undefined);
  };
  return (
    <Screen title={title} windowTitle="A website is asking">
      <Site
        origin={origin}
        {...(more > 0 && { note: `${String(more)} more waiting after this` })}
      />
      <Cautions cautions={cautions} network={network.name} nameOf={nameOf} />
      {children}
      <Form
        className="sticky -bottom-5 z-10 -mx-5 mt-auto -mb-5 flex flex-col gap-3 border-t border-line bg-ink px-5 pt-4 pb-5"
        onSubmit={async (field) => {
          // Too fast to have been meant.
          if (choice === undefined || !isSettled) return;
          if (isDangerous && !field('sure')) {
            throw new Error('If you are sure, tick the box first.');
          }
          try {
            await ask('acceptSiteRequest', { id, choice });
          } catch (error) {
            const isExpired = error instanceof RequestError && error.code === 'expired';
            if (!isExpired || !onExpired) throw error;
            onExpired();
            throw new Error('This was out of date, so Kiwi looked again. Check it once more.', {
              cause: error,
            });
          }
        }}
      >
        {isDangerous && choice !== undefined && (
          <Checkbox name="sure" label="I checked this, and I still want it." />
        )}
        <div className={cn('grid gap-3', choice !== undefined && 'grid-cols-2')}>
          <Button variant="secondary" onClick={reject(false)}>
            Reject
          </Button>
          {choice !== undefined && (
            <Submit
              variant={isDangerous ? 'risk' : 'primary'}
              busy={busy}
              {...(!isSettled && { 'aria-disabled': true })}
            >
              {action}
            </Submit>
          )}
        </div>
        {isInsistent && (
          <Button variant="quiet" size="small" onClick={reject(true)}>
            Reject, and ignore it for an hour
          </Button>
        )}
      </Form>
    </Screen>
  );
}

/** The name of an address, if it is one of the user's accounts. */
function useNameOf() {
  const { accounts } = useOpenWallet();
  return (address: string) => accounts.find((account) => account.address === address)?.name;
}

/** The account and the network that this is about. */
function Facts({ request, children }: { readonly request: SiteRequestView; children?: ReactNode }) {
  const nameOf = useNameOf();
  const { account, network } = request;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5">
      <Fact title="Account">{nameOf(account) ?? shortAddress(account)}</Fact>
      <Fact title="Network">{network.name}</Fact>
      {children}
    </dl>
  );
}

function Connect({
  request,
  cautions,
}: {
  readonly request: SiteRequestView;
  readonly cautions: readonly SiteCaution[];
}) {
  const { accounts } = useOpenWallet();
  const [account, setAccount] = useState(request.account);
  return (
    <Decision
      request={request}
      title="Connect this website?"
      cautions={cautions}
      action="Connect"
      busy="Connecting…"
      choice={account}
    >
      <p className="leading-relaxed text-moss">
        It can then see one account: its address, what it owns and what it has done. It cannot move
        anything. For that, it has to ask you every time. It starts on {request.network.name}.
      </p>
      <fieldset>
        <legend className="mb-1 font-medium">Which account may it see?</legend>
        {accounts.map(({ address, name }) => (
          <label
            key={address}
            className="-mx-3 flex cursor-pointer items-center gap-3.5 rounded-sm px-3 py-2.5 transition-colors duration-[120ms] hover:bg-panel has-checked:bg-panel has-focus-visible:outline-2 has-focus-visible:outline-kiwi"
          >
            <input
              type="radio"
              name="account"
              value={address}
              checked={address === account}
              onChange={() => {
                setAccount(address);
              }}
              className="sr-only"
            />
            <AccountRing address={address} className="size-9" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{name}</span>
              <span className="block font-mono text-sm text-moss">{shortAddress(address)}</span>
            </span>
            {address === account && <CheckIcon className="size-5 text-kiwi" aria-hidden="true" />}
          </label>
        ))}
      </fieldset>
    </Decision>
  );
}

type Wish<K extends SiteWish['kind']> = Extract<SiteWish, { kind: K }>;

const Quoted = ({ children }: { readonly children: string }) => (
  <p
    // Long messages scroll, also with the keyboard.
    tabIndex={0}
    className="max-h-72 overflow-y-auto rounded-sm border border-line bg-panel px-3.5 py-3 font-mono text-sm leading-relaxed break-words whitespace-pre-wrap"
  >
    {children}
  </p>
);

function Message({
  request,
  wish,
}: {
  readonly request: SiteRequestView;
  readonly wish: Wish<'message'>;
}) {
  return (
    <Decision
      request={request}
      title="Sign this message?"
      cautions={wish.cautions}
      action="Sign"
      busy="Signing…"
      choice=""
    >
      <section aria-label="The message" className="flex flex-col gap-2">
        <h2 className="text-moss">{wish.text === null ? 'Data that is no text' : 'It says'}</h2>
        <Quoted>{wish.text ?? wish.bytes}</Quoted>
      </section>
      <p className="text-sm text-moss">
        A signature costs nothing. It proves that this account is yours and that you agree.
      </p>
      <Facts request={request} />
    </Decision>
  );
}

/** Typed data field by field, exactly as it gets signed. */
function Fields({ fields }: { readonly fields: readonly TypedDataField[] }) {
  if (fields.length === 0) return <p className="text-sm text-moss">Nothing</p>;
  return (
    <ul className="flex flex-col gap-1.5">
      {fields.map(({ name, value }, at) => (
        <li key={at} className="min-w-0">
          <span className="text-moss">{name === '' ? `${String(at + 1)}.` : name}</span>{' '}
          {typeof value === 'string' ? (
            <span className="font-mono text-sm break-all whitespace-pre-wrap">
              {value === '' ? '(empty)' : value}
            </span>
          ) : (
            <div className="mt-1 border-l border-line pl-3">
              <Fields fields={value} />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

const Everything = ({ wish }: { readonly wish: Wish<'typed-data'> }) => (
  <>
    <section aria-label="What it says" className="flex flex-col gap-2">
      <h2 className="font-medium">{wish.title}</h2>
      <Fields fields={wish.message} />
    </section>
    <section aria-label="Who will use it" className="flex flex-col gap-2">
      <h2 className="font-medium">For</h2>
      <Fields fields={wish.domain} />
    </section>
  </>
);

function TypedData({
  request,
  wish,
}: {
  readonly request: SiteRequestView;
  readonly wish: Wish<'typed-data'>;
}) {
  return (
    <Decision
      request={request}
      title="Sign this data?"
      cautions={wish.cautions}
      action="Sign"
      busy="Signing…"
      choice=""
    >
      <Everything wish={wish} />
      <Facts request={request} />
    </Decision>
  );
}

/** What Kiwi finds out by asking the network. It asks again when that is too old to be approved. */
function useReview(id: string) {
  const [found, setFound] = useState<{ review?: SiteReview; problem?: string }>({});
  const examine = useCallback(() => {
    send('examineSiteRequest', { id }).then(
      (review) => {
        setFound({ review });
      },
      (error: unknown) => {
        setFound({ problem: error instanceof Error ? error.message : 'Something went wrong.' });
      },
    );
  }, [id]);
  useEffect(() => {
    examine();
    const timer = setInterval(examine, LOOK_AGAIN);
    return () => {
      clearInterval(timer);
    };
  }, [examine]);
  /** Forgets what it knows, because that can no longer be approved. */
  const startOver = () => {
    setFound({});
    examine();
  };
  return { ...found, startOver };
}

/** Shorter than the time that a transaction can be approved. */
const LOOK_AGAIN = 4 * 60_000;

const Trying = () => <Looking>Kiwi is trying this out, to see what it would really do.</Looking>;

function Problem({ text, onRetry }: { readonly text: string; readonly onRetry: () => void }) {
  return (
    <Notice role="alert">
      <p>{text}</p>
      <Button variant="quiet" size="small" className="mt-1 -ml-3" onClick={onRetry}>
        Try again
      </Button>
    </Notice>
  );
}

function Permit({
  request,
  wish,
}: {
  readonly request: SiteRequestView;
  readonly wish: Wish<'typed-data'>;
}) {
  const { review, problem, startOver } = useReview(request.id);
  return (
    <Decision
      request={request}
      title="Let somebody spend a token?"
      cautions={[...(review?.cautions ?? []), ...wish.cautions]}
      action="Allow"
      busy="Signing…"
      choice={review && ''}
    >
      {review && <Grants grants={review.grants} />}
      {!review && !problem && <Trying />}
      {problem !== undefined && <Problem text={problem} onRetry={startOver} />}
      <p className="text-sm text-moss">
        This is only a signature, so it costs nothing and does not show up in your activity. It
        still works like a transaction.
      </p>
      <Facts request={request} />
      <details className="text-sm">
        <summary className="cursor-pointer text-moss hover:text-chalk">Everything in it</summary>
        <div className="mt-3 flex flex-col gap-4">
          <Everything wish={wish} />
        </div>
      </details>
    </Decision>
  );
}

const TITLES: Record<NonNullable<SiteReview['transaction']>['kind'], string> = {
  send: 'Send this?',
  'send-item': 'Send this NFT?',
  approve: 'Let somebody spend a token?',
  revoke: 'Take back a permission?',
  call: 'Approve this transaction?',
  create: 'Make a new contract?',
  cancel: 'Send nothing to yourself?',
};

function SiteTransaction({ request }: { readonly request: SiteRequestView }) {
  const nameOf = useNameOf();
  const { review, problem, startOver } = useReview(request.id);
  const transaction = review?.transaction;
  return (
    <Decision
      request={request}
      title={titleOf(review)}
      cautions={review?.cautions ?? []}
      action="Approve"
      busy="Sending…"
      choice={review?.id}
      onExpired={startOver}
    >
      {!review && !problem && <Trying />}
      {problem !== undefined && <Problem text={problem} onRetry={startOver} />}
      {review && <Changes changes={review.changes} items={review.items} />}
      {review && <Grants grants={review.grants} />}
      {transaction && review.grants.length === 0 && (
        <Person
          title={WHO[transaction.kind]}
          address={transaction.recipient}
          name={nameOf(transaction.recipient)}
        />
      )}
      <Facts request={request}>
        {transaction && (
          <Fact title="Fee">
            About {about(transaction.fee)} {transaction.symbol}, at most{' '}
            {about(transaction.highestFee)}
          </Fact>
        )}
      </Facts>
      {transaction && transaction.data !== '0x' && (
        <details className="text-sm">
          <summary className="cursor-pointer text-moss hover:text-chalk">
            What the contract gets to read
          </summary>
          <div className="mt-3">
            <Quoted>{transaction.data}</Quoted>
          </div>
        </details>
      )}
    </Decision>
  );
}

/** The most serious part decides. */
function titleOf(review: SiteReview | undefined): string {
  if (review?.cautions.some(({ kind }) => kind === 'whole-collection')) {
    return 'Let somebody take a whole collection?';
  }
  return review?.transaction ? TITLES[review.transaction.kind] : 'Approve this transaction?';
}

const WHO: Record<NonNullable<SiteReview['transaction']>['kind'], string> = {
  send: 'To',
  'send-item': 'To',
  approve: 'Who may spend it',
  revoke: 'Who may no longer spend it',
  call: 'The contract that does this',
  create: 'Where the contract will be',
  cancel: 'To',
};

/** What the account would have more or less. Kiwi has tried it out, and does not repeat what the website claims. */
function Changes({
  changes,
  items,
}: {
  readonly changes: readonly ChangeView[] | null;
  readonly items: readonly ItemView[];
}) {
  if (changes === null) return null;
  const isNothing = changes.length === 0 && items.length === 0;
  // What leaves comes first.
  const sorted = [...changes].sort(
    (one, other) => Number(one.isIncoming) - Number(other.isIncoming),
  );
  return (
    <section aria-label="What would change" className="flex flex-col gap-2">
      <h2 className="font-medium">What would change</h2>
      {isNothing && <p className="text-moss">Nothing leaves your account, and nothing arrives.</p>}
      <ul>
        {sorted.map((change) => (
          <Row
            key={`${change.address ?? ''} ${String(change.isIncoming)}`}
            isIncoming={change.isIncoming}
          >
            {nameChange(change)}
          </Row>
        ))}
        {items.map(({ collection, id, amount, name, isIncoming }, at) => (
          <Row key={`${String(at)} ${collection} ${id}`} isIncoming={isIncoming}>
            {amount !== '1' && `${amount} × `}
            {name || 'Item'} #{shortId(id)}
            {/* Anybody can take the name of another collection, but not its address. */}
            <span className="block font-mono text-sm font-normal text-moss" title={collection}>
              {shortAddress(collection)}
            </span>
          </Row>
        ))}
      </ul>
    </section>
  );
}

const Row = ({
  isIncoming,
  children,
}: {
  readonly isIncoming: boolean;
  readonly children: ReactNode;
}) => (
  <li className="flex items-baseline justify-between gap-4 border-t border-line py-2.5 last:border-b">
    <span className="shrink-0 text-moss">{isIncoming ? 'You get' : 'You give'}</span>
    <span
      className={cn(
        'min-w-0 text-right text-lg font-medium break-words',
        isIncoming && 'text-kiwi',
      )}
    >
      {children}
    </span>
  </li>
);

/** What leaves is exact. What arrives can still change a little until it happens. */
function nameChange({ isIncoming, amount, symbol, address }: ChangeView): string {
  if (amount === null) return `Some of the token ${shortAddress(address ?? '')}`;
  return isIncoming ? `About ${shortAmount(amount)} ${symbol}` : `${amount} ${symbol}`;
}

/** Who could take something later, without asking again. */
function Grants({ grants }: { readonly grants: readonly GrantView[] }) {
  if (grants.length === 0) return null;
  return (
    <section aria-label="Who could take something later" className="flex flex-col gap-3">
      {grants.map((grant, at) => (
        <div
          key={`${String(at)} ${grant.address} ${grant.spender}`}
          className="flex flex-col gap-2 border-t border-line pt-3"
        >
          <p className={cn('text-lg font-medium', grant.limit === null && 'text-amber')}>
            {nameGrant(grant)}
          </p>
          <p className="text-sm text-moss">could be taken later, without asking you, by</p>
          <Exact text={grant.spender} perLine={5} />
        </div>
      ))}
    </section>
  );
}

function nameGrant({ limit, token, address, collection }: GrantView): string {
  const contract = collection ? `${collection} (${shortAddress(address)})` : shortAddress(address);
  if (limit === null) return token ? `All your ${token.symbol}` : `All of ${contract}`;
  if ('item' in limit) return `Item #${shortId(limit.item)} of ${contract}`;
  // Without its decimals, only the smallest units are known.
  return token
    ? `Up to ${limit.amount} ${token.symbol}`
    : `Up to ${limit.amount} of the smallest units of ${shortAddress(address)}`;
}

function SwitchNetwork({
  request,
  to,
}: {
  readonly request: SiteRequestView;
  readonly to: Wish<'switch-network'>['to'];
}) {
  return (
    <Decision
      request={request}
      title={`Use ${to.name} on this website?`}
      action="Switch"
      busy="Switching…"
      choice=""
    >
      <p className="leading-relaxed text-moss">
        {siteName(request.origin)} uses {request.network.name} at the moment. Kiwi itself stays
        where it is, and so do all other websites.
      </p>
      <Facts request={request}>
        <Fact title="From now on">
          {to.name}
          {to.isTest && ', where money is worth nothing'}
        </Fact>
      </Facts>
    </Decision>
  );
}

function AddSiteNetwork({
  request,
  network,
}: {
  readonly request: SiteRequestView;
  readonly network: Wish<'add-network'>['network'];
}) {
  return (
    <Decision
      request={request}
      title="Add a network?"
      action="Add and use it"
      busy="Checking…"
      choice=""
    >
      <Notice>
        The website has chosen all of this, and Kiwi cannot check it. A dishonest server can show
        balances that do not exist. Look the chain ID up somewhere else.
      </Notice>
      <Facts request={request}>
        <Fact title="From now on">{network.name}</Fact>
        <Fact title="Chain ID">{network.chainId}</Fact>
        <Fact title="Currency">{network.symbol}</Fact>
        <Fact title="Server">{hostOf(network.server)}</Fact>
      </Facts>
      <p className="text-sm text-moss">
        Kiwi has not talked to this server yet. It does so once you say yes.
      </p>
    </Decision>
  );
}

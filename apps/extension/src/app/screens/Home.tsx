import {
  AccountRing,
  Button,
  buttonVariants,
  cn,
  Notice,
  shortAddress,
  shortAmount,
} from '@kiwi-wallet/ui';
import { ChevronDownIcon } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Link } from 'react-router';

import type { Answer, PricesView, SiteView } from '../../protocol.ts';
import { useAnswer, usePrices } from '../answers.ts';
import { useHistory } from '../history.ts';
import { isPopup, Screen, StepLink } from '../layout.tsx';
import { useNetwork } from '../network.tsx';
import { dollars, worth } from '../numbers.ts';
import { nameAsker, siteName } from '../sites.tsx';
import { Value } from '../value.tsx';
import { ask, checkConnection, request, useOpenWallet, useWallet } from '../wallet.ts';
import { History } from './Activity.tsx';

const REFRESH_EVERY = 15_000;
const RECENT = 3;

/** What the account in use has on the network in use. */
export function Home() {
  const { accounts, selected, hasPhrase, backedUp, services } = useOpenWallet();
  const { symbol, isTest } = useNetwork();
  const { answer: balances, hasFailed } = useAnswer(
    'getBalances',
    {},
    { every: REFRESH_EVERY, followsWallet: true },
  );
  const prices = usePrices();
  const { items } = useHistory();
  const account = accounts.find(({ address }) => address === selected);
  const owned = balances?.tokens.filter(
    ({ token, balance }) => balance !== '0' || !token.isVerified,
  );
  const recent = items?.slice(0, RECENT);
  // Whoever comes back here has finished a transfer or given it up.
  useEffect(() => {
    useWallet.setState({ review: undefined, wish: undefined, chosen: undefined });
  }, []);

  return (
    <Screen title="Home" isTitleHidden>
      <Waiting />
      {isPopup() && <SiteInTab />}
      <div className="flex flex-col gap-4">
        <Link
          to="/accounts"
          className="group -mx-3 flex items-center gap-3.5 rounded-sm px-3 py-2 transition-colors duration-[120ms] hover:bg-panel"
        >
          <AccountRing address={selected} className="size-10" />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium group-hover:text-kiwi">
              {account?.name}
            </span>
            <span className="block font-mono text-sm text-moss">{shortAddress(selected)}</span>
          </span>
          <span className="sr-only">Choose another account</span>
          <ChevronDownIcon className="size-4 text-moss" />
        </Link>
        <div>
          <p className="text-4xl font-medium tracking-tight" title={balances?.native}>
            {balances ? (
              shortAmount(balances.native)
            ) : (
              <span className="text-edge">{hasFailed ? 'Unknown' : '…'}</span>
            )}{' '}
            <span className="text-2xl text-moss">{symbol}</span>
          </p>
          {isTest && <p className="text-sm text-moss">Test money, worth nothing</p>}
          <Total balances={balances} hasFailed={hasFailed} prices={prices} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <StepLink to="/send" inTab className={buttonVariants()}>
          Send
        </StepLink>
        <Link to="/receive" className={buttonVariants({ variant: 'secondary' })}>
          Receive
        </Link>
      </div>

      {hasPhrase && !backedUp && (
        <Notice>
          <p>
            Your recovery phrase isn’t written down. If you lose this device, you lose these
            accounts.
          </p>
          <StepLink
            to="/backup"
            inTab
            className="mt-2 inline-block font-medium text-kiwi underline underline-offset-4 hover:text-chalk"
          >
            Write it down now
          </StepLink>
        </Notice>
      )}
      <ConnectionProblem />

      <Section title="Tokens" to="/tokens" action="Manage">
        {owned && owned.length > 0 ? (
          <ul>
            {owned.map(({ token, balance }) => (
              <li
                key={token.address}
                className="flex items-baseline justify-between gap-4 border-t border-line py-2.5 last:border-b"
              >
                <span className="min-w-0">
                  <span className="font-medium">{token.symbol}</span>{' '}
                  <span className={cn('text-sm', token.isVerified ? 'text-moss' : 'text-amber')}>
                    {token.isVerified ? token.name : 'Unverified'}
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  <span title={balance ?? undefined}>
                    {balance === null ? 'Unknown' : shortAmount(balance)}
                  </span>
                  {balance !== null && (
                    <Value prices={prices} amount={balance} token={token.address} />
                  )}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-moss">
            {balances ? 'None of the tokens in your list.' : hasFailed ? 'Unknown' : '…'}
          </p>
        )}
      </Section>

      <Section title="NFTs" to="/nfts" action="Open the gallery" inTab>
        <p className="text-sm text-moss">
          Pictures, tickets, names and other things that are yours.
        </p>
      </Section>

      <Section title="Activity" to="/activity" action="Show all">
        {recent && recent.length > 0 ? (
          <History items={recent} />
        ) : (
          <p className="text-sm text-moss">
            {services?.isConnected
              ? 'What you send and receive appears here.'
              : 'What you send with Kiwi appears here.'}
          </p>
        )}
      </Section>
    </Screen>
  );
}

/** A website that waits for an answer, although no window is open. For example, because nobody has used it yet. */
function Waiting() {
  const { waiting } = useOpenWallet();
  if (waiting === null) return null;
  return (
    <Notice>
      <p>
        <span className="break-words">{nameAsker(waiting)}</span> is waiting for your answer.
      </p>
      <Button
        variant="quiet"
        size="small"
        className="mt-1 -ml-3"
        onClick={() => {
          request('showSiteRequest', {}).then(
            () => {
              if (isPopup()) window.close();
            },
            () => undefined,
          );
        }}
      >
        See what it wants
      </Button>
    </Notice>
  );
}

/** What the website behind the popup may see. Kiwi knows only websites that have asked it something. */
function SiteInTab() {
  const { accounts, selected } = useOpenWallet();
  const [tab, setTab] = useState<number>();
  useEffect(() => {
    chrome.tabs.query({ active: true, currentWindow: true }).then(
      ([active]) => {
        setTab(active?.id);
      },
      () => undefined,
    );
  }, []);
  const { answer } = useAnswer(
    'getSiteInTab',
    { tab: tab ?? 0 },
    { followsWallet: true, isOn: tab !== undefined },
  );
  if (!answer) return null;
  const { origin, site } = answer;
  const nameOf = (address: string) => accounts.find((one) => one.address === address)?.name ?? '';
  return (
    <section aria-label="This website" className="border-l-2 border-line pl-3.5 text-sm">
      <p className="font-medium break-all">{siteName(origin)}</p>
      <p className="text-moss">
        {site ? `Sees ${nameOf(site.account)}, on ${site.network}` : 'Sees no account of yours'}
      </p>
      {site && site.account !== selected && (
        <Switch site={site} name={nameOf(selected)} account={selected} />
      )}
    </section>
  );
}

/** A website keeps its account when the user looks at another one here. This offers to change that. */
const Switch = ({
  site: { origin },
  account,
  name,
}: {
  readonly site: SiteView;
  readonly account: string;
  readonly name: string;
}) => (
  <Button
    variant="quiet"
    size="small"
    className="-ml-3"
    onClick={() => {
      ask('setSiteAccount', { origin, address: account });
    }}
  >
    Show it {name} instead
  </Button>
);

interface TotalProps {
  readonly balances: Answer<'getBalances'> | undefined;
  readonly hasFailed: boolean;
  readonly prices: ReturnType<typeof usePrices>;
}

/**
 * What everything on this network is worth together. The line is there from the start, so that the buttons below it
 * stay where they are.
 */
function Total({ balances, hasFailed, prices }: TotalProps) {
  const { name } = useNetwork();
  const isConnected = useOpenWallet().services?.isConnected;
  if (prices === 'off') return null;
  const sum = balances && prices !== 'loading' ? addUp(balances, prices) : undefined;
  return (
    <p className="mt-1 flex flex-wrap items-baseline justify-between gap-x-4 text-moss">
      {sum === undefined ? (hasFailed ? 'Unknown' : '…') : describeSum(sum, name)}
      {isConnected && (
        <Link to="/portfolio" className="text-sm hover:text-chalk">
          All networks
        </Link>
      )}
    </p>
  );
}

/** `null` if nothing has a price. */
type Sum = { readonly value: number; readonly isComplete: boolean } | null;

/** It never claims to be complete if something has no price. */
const describeSum = (sum: Sum, network: string) =>
  sum === null
    ? 'Price unavailable'
    : `${sum.isComplete ? '' : 'At least '}${dollars(sum.value)} on ${network}`;

function addUp(balances: Answer<'getBalances'>, prices: PricesView): Sum {
  const owned = [
    { amount: balances.native, price: prices[''] },
    ...balances.tokens
      .filter(({ balance }) => balance !== '0')
      .map(({ token, balance }) => ({
        amount: balance ?? '0',
        price: balance === null ? undefined : prices[token.address],
      })),
  ];
  const known = owned.flatMap(({ amount, price }) =>
    price === undefined ? [] : [worth(amount, price)],
  );
  return known.length === 0
    ? null
    : {
        value: known.reduce((total, value) => total + value, 0),
        isComplete: known.length === owned.length,
      };
}

interface SectionProps {
  readonly title: string;
  readonly to: string;
  readonly action: string;
  readonly inTab?: boolean;
  readonly children: ReactNode;
}

const Section = ({ title, to, action, inTab = false, children }: SectionProps) => (
  <section aria-label={title} className="flex flex-col gap-2">
    <div className="flex items-baseline justify-between">
      <h2 className="font-medium">{title}</h2>
      <StepLink to={to} inTab={inTab} className="text-sm text-moss hover:text-chalk">
        {action}
      </StepLink>
    </div>
    {children}
  </section>
);

function ConnectionProblem() {
  const { networks } = useOpenWallet();
  const network = useNetwork();
  const hasFailed = useWallet(({ connection }) => connection === 'failed');
  if (!hasFailed) return null;
  const position = networks.indexOf(network) + 1;
  return (
    <Notice>
      <p>Kiwi can’t reach {network.name} right now. Your accounts are safe.</p>
      <div className="mt-1 -ml-3 flex flex-wrap">
        <Button variant="quiet" size="small" onClick={() => void checkConnection()}>
          Try again
        </Button>
        <Link
          to={`/networks/${String(position)}`}
          className={buttonVariants({ variant: 'quiet', size: 'small' })}
        >
          See what is wrong
        </Link>
      </div>
    </Notice>
  );
}

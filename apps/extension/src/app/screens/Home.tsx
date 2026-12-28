import { AccountRing, Button, buttonVariants, cn, Notice } from '@kiwi-wallet/ui';
import { ChevronDownIcon } from 'lucide-react';
import { type ReactNode, useEffect } from 'react';
import { Link } from 'react-router';

import type { Answer, PricesView } from '../../protocol.ts';
import { shortAddress } from '../address.tsx';
import { useAnswer, usePrices } from '../answers.ts';
import { useHistory } from '../history.ts';
import { Screen, StepLink } from '../layout.tsx';
import { useNetwork } from '../network.tsx';
import { dollars, short, worth } from '../numbers.ts';
import { Value } from '../value.tsx';
import { checkConnection, useOpenWallet, useWallet } from '../wallet.ts';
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
    useWallet.setState({ review: undefined, wish: undefined });
  }, []);

  return (
    <Screen title="Home" isTitleHidden>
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
              short(balances.native)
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
                    {balance === null ? 'Unknown' : short(balance)}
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
  readonly children: ReactNode;
}

const Section = ({ title, to, action, children }: SectionProps) => (
  <section aria-label={title} className="flex flex-col gap-2">
    <div className="flex items-baseline justify-between">
      <h2 className="font-medium">{title}</h2>
      <Link to={to} className="text-sm text-moss hover:text-chalk">
        {action}
      </Link>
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

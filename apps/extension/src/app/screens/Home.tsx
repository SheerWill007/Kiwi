import { AccountRing, Button, buttonVariants, cn, Notice } from '@kiwi-wallet/ui';
import { ChevronDownIcon } from 'lucide-react';
import { type ReactNode, useEffect } from 'react';
import { Link } from 'react-router';

import { shortAddress } from '../address.tsx';
import { useActivity, useAnswer } from '../answers.ts';
import { Screen, StepLink } from '../layout.tsx';
import { useNetwork } from '../network.tsx';
import { short } from '../numbers.ts';
import { checkConnection, useOpenWallet, useWallet } from '../wallet.ts';
import { ActivityRow } from './Activity.tsx';

const REFRESH_EVERY = 15_000;
const RECENT = 3;

/** What the account in use has on the network in use. */
export function Home() {
  const { accounts, selected, hasPhrase, backedUp } = useOpenWallet();
  const { symbol, isTest } = useNetwork();
  const { answer: balances, hasFailed } = useAnswer('getBalances', {}, REFRESH_EVERY);
  const { entries } = useActivity();
  const account = accounts.find(({ address }) => address === selected);
  const owned = balances?.tokens.filter(
    ({ token, balance }) => balance !== '0' || !token.isVerified,
  );
  const recent = entries?.slice(0, RECENT);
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
        <p className="text-4xl font-medium tracking-tight" title={balances?.native}>
          {balances ? (
            short(balances.native)
          ) : (
            <span className="text-edge">{hasFailed ? 'Unknown' : '…'}</span>
          )}{' '}
          <span className="text-2xl text-moss">{symbol}</span>
          {isTest && <span className="block text-sm text-moss">Test money, worth nothing</span>}
        </p>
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
                <span title={balance ?? undefined}>
                  {balance === null ? 'Unknown' : short(balance)}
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
          <ul>
            {recent.map((entry, at) => (
              <ActivityRow key={entry.hash} entry={entry} position={at + 1} />
            ))}
          </ul>
        ) : (
          <p className="text-sm text-moss">What you send with Kiwi appears here.</p>
        )}
      </Section>
    </Screen>
  );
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

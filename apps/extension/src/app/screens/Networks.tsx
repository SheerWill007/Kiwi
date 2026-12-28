import { buttonVariants, cn, SeedMark } from '@kiwi-wallet/ui';
import { ChevronRightIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';

import type { Answer, Fields, Network, RequestName, ServerReport } from '../../protocol.ts';
import { send } from '../client.ts';
import { Form, Submit } from '../Form.tsx';
import { Screen } from '../layout.tsx';
import { hostOf } from '../network.tsx';
import { ask, request, useOpenWallet } from '../wallet.ts';

const GROUPS: { title?: string; has: (network: Network) => boolean }[] = [
  { has: ({ isBuiltIn, isTest }) => isBuiltIn && !isTest },
  { title: 'For testing', has: ({ isTest }) => isTest },
  { title: 'Added by you', has: ({ isBuiltIn }) => !isBuiltIn },
];

export function Networks() {
  const { networks } = useOpenWallet();
  return (
    <Screen
      title="Networks"
      back="/"
      intro="Kiwi uses one at a time. Your accounts have the same address on all of them."
    >
      {GROUPS.map(({ title, has }) => {
        const group = networks.filter(has);
        if (group.length === 0) return null;
        return (
          <section key={title ?? 'main'} aria-label={title ?? 'Main networks'}>
            {title !== undefined && <h2 className="mb-2 text-sm text-moss">{title}</h2>}
            <ul>
              {group.map((network) => (
                <Row
                  key={network.chainId}
                  network={network}
                  position={networks.indexOf(network) + 1}
                />
              ))}
            </ul>
          </section>
        );
      })}
      <Link to="/networks/add" className={buttonVariants({ variant: 'secondary' })}>
        Add a network
      </Link>
    </Screen>
  );
}

function Row({ network, position }: { readonly network: Network; readonly position: number }) {
  const navigate = useNavigate();
  const isInUse = useOpenWallet().network === network.chainId;
  const { chainId, name, symbol } = network;
  return (
    <li className="flex items-center border-t border-line last:border-b">
      <button
        type="button"
        aria-current={isInUse || undefined}
        onClick={() => {
          ask('selectNetwork', { chainId });
          void navigate('/');
        }}
        className="group -ml-3 flex min-w-0 flex-1 cursor-pointer items-center gap-3.5 rounded-sm px-3 py-2.5 text-left transition-colors duration-[120ms] hover:bg-panel"
      >
        <SeedMark className={cn('h-4', isInUse ? 'text-kiwi' : 'text-line')} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium group-hover:text-kiwi">{name}</span>
          <span className="block truncate text-sm text-moss">
            {symbol}, chain ID {chainId}
            {isInUse && ', in use'}
          </span>
        </span>
      </button>
      <Link
        to={`/networks/${String(position)}`}
        aria-label={`About ${name}`}
        title={`About ${name}`}
        className={cn(buttonVariants({ variant: 'quiet', size: 'icon' }), '-mr-2.5')}
      >
        <ChevronRightIcon />
      </Link>
    </li>
  );
}

/** The network at the position in the address bar, counted from 1. */
export function useNetworkAt(): { network: Network | undefined; path: string } {
  const { position = '' } = useParams();
  const { networks } = useOpenWallet();
  return { network: networks[Number(position) - 1], path: `/networks/${position}` };
}

export function NetworkDetails() {
  const { network, path } = useNetworkAt();
  return network ? <Details network={network} path={path} /> : <Navigate to="/networks" replace />;
}

function Details({ network, path }: { readonly network: Network; readonly path: string }) {
  const navigate = useNavigate();
  const isInUse = useOpenWallet().network === network.chainId;
  const { chainId, name, symbol, servers, hasOwnServer, isBuiltIn, isTest } = network;
  const all = servers.join(' ');
  return (
    <Screen title={name} windowTitle="Network" back="/networks">
      <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5">
        <dt className="text-moss">Chain ID</dt>
        <dd>{chainId}</dd>
        <dt className="text-moss">Currency</dt>
        <dd>{isTest ? `${symbol}, worth nothing` : symbol}</dd>
        <dt className="text-moss">A transfer costs</dt>
        <dd aria-live="polite">
          <Fee key={all} chainId={chainId} symbol={symbol} />
        </dd>
      </dl>

      <section aria-labelledby="servers" className="flex flex-col gap-3">
        <h2 id="servers" className="font-medium">
          {servers.length === 1 ? 'Server' : 'Servers'}
        </h2>
        <ul aria-live="polite">
          {servers.map((server) => (
            <Server key={server} chainId={chainId} server={server} />
          ))}
        </ul>
        <p className="text-sm text-moss">
          {hasOwnServer
            ? 'You chose this server, so Kiwi asks no other.'
            : 'Kiwi asks the next one only when the first one fails.'}{' '}
          Whoever runs a server can see your IP address and which accounts Kiwi asks about.
        </p>
      </section>

      {!isInUse && (
        <Form
          className="flex flex-col"
          onSubmit={async () => {
            await request('selectNetwork', { chainId });
            await navigate('/');
          }}
        >
          <Submit busy="Switching…">Use this network</Submit>
        </Form>
      )}
      <div className="flex flex-wrap gap-3">
        <Link
          to={`${path}/server`}
          className={buttonVariants({ variant: 'secondary', size: 'small' })}
        >
          {hasOwnServer ? 'Use another server' : 'Use my own server'}
        </Link>
        {isBuiltIn && hasOwnServer && (
          <QuietButton
            onClick={() => {
              ask('resetServer', { chainId });
            }}
          >
            Go back to Kiwi’s servers
          </QuietButton>
        )}
        {!isBuiltIn && (
          <QuietButton
            onClick={() => {
              ask('removeNetwork', { chainId });
              void navigate('/networks');
            }}
          >
            Remove this network
          </QuietButton>
        )}
      </div>
    </Screen>
  );
}

const QuietButton = (props: React.ComponentProps<'button'>) => (
  <button
    type="button"
    className={buttonVariants({ variant: 'quiet', size: 'small' })}
    {...props}
  />
);

/**
 * Asks something that needs a server, once. Until the answer is there, this is `undefined`, and `null` means
 * that there will be none.
 */
function useAnswer<N extends RequestName>(name: N, fields: Fields<N>) {
  const [answer, setAnswer] = useState<Answer<N> | null>();
  const question = JSON.stringify(fields);
  useEffect(() => {
    let isCurrent = true;
    const show = (value: Answer<N> | null) => {
      if (isCurrent) setAnswer(value);
    };
    send(name, JSON.parse(question) as Fields<N>).then(show, () => {
      show(null);
    });
    return () => {
      isCurrent = false;
    };
  }, [name, question]);
  return answer;
}

function Fee({ chainId, symbol }: { readonly chainId: number; readonly symbol: string }) {
  const fee = useAnswer('getTransferFee', { chainId });
  if (fee === undefined) return 'Asking…';
  if (fee === null) return 'No server can say';
  const about = Number(fee).toLocaleString('en', { maximumSignificantDigits: 2 });
  return `About ${about} ${symbol} now`;
}

function Server({ chainId, server }: { readonly chainId: number; readonly server: string }) {
  const report = useAnswer('inspectServer', { chainId, server });
  const color = !report
    ? 'animate-pulse text-edge'
    : report.status === 'works'
      ? 'text-kiwi'
      : 'text-amber';
  return (
    <li className="flex gap-3.5 border-t border-line py-2.5 last:border-b">
      <SeedMark className={cn('mt-1 h-4', color)} />
      <span className="min-w-0">
        <span className="block break-words">{hostOf(server)}</span>
        <span className="block text-sm text-moss">{report ? describe(report) : 'Asking…'}</span>
      </span>
    </li>
  );
}

function describe(report: ServerReport): string {
  switch (report.status) {
    case 'works':
      return `Works, latest block ${report.block.toLocaleString('en')}`;
    case 'chain':
      return `Is on chain ID ${String(report.chainId)}, so Kiwi won’t use it`;
    case 'silent':
      return 'Does not answer';
    case 'limit':
      return 'Gets too many requests right now';
    case 'nonsense':
      return 'Gives answers that cannot be right';
    case 'refused':
      return 'Refuses to answer';
  }
}

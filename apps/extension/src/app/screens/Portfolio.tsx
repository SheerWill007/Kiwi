import { Notice, shortAmount } from '@kiwi-wallet/ui';

import type { HoldingView } from '../../protocol.ts';
import { useAnswer } from '../answers.ts';
import { Screen } from '../layout.tsx';
import { dollars } from '../numbers.ts';
import { useOpenWallet } from '../wallet.ts';
import { Unreachable } from './Permissions.tsx';
import { NeedsServer } from './Services.tsx';

const TITLE = 'Everything on all networks';

export function Portfolio() {
  const isConnected = useOpenWallet().services?.isConnected;
  return isConnected ? <Holdings /> : <NeedsServer title={TITLE} />;
}

const valueOf = ({ usd }: HoldingView) => (usd === null ? -1 : Number(usd));

/** Everything the account in use owns, with what makes up most of it at the top. */
function Holdings() {
  const { accounts, selected } = useOpenWallet();
  const { answer, hasFailed } = useAnswer('getPortfolio', {}, { followsWallet: true });
  const name = accounts.find(({ address }) => address === selected)?.name;
  const total = Number(answer?.totalUsd ?? 0);
  const holdings = answer?.holdings.toSorted((one, other) => valueOf(other) - valueOf(one));
  return (
    <Screen title={TITLE} windowTitle="All networks" back="/" intro={name}>
      <p className="text-4xl font-medium tracking-tight">
        {answer ? dollars(total) : <span className="text-edge">{hasFailed ? 'Unknown' : '…'}</span>}
        {answer?.isComplete === false && (
          <span className="mt-1 block text-sm tracking-normal text-moss">
            Without what has no price
          </span>
        )}
      </p>
      {hasFailed && (
        <Notice>The server does not answer. {answer && 'This may be out of date.'}</Notice>
      )}
      <Unreachable chainIds={answer?.unreachable ?? []} />
      {holdings && holdings.length > 0 && (
        <ul>
          {holdings.map((holding) => (
            <Row
              key={`${String(holding.chainId)} ${holding.token ?? ''}`}
              holding={holding}
              total={total}
            />
          ))}
        </ul>
      )}
      {holdings?.length === 0 && <p className="text-moss">Nothing yet.</p>}
      {holdings && (
        <p className="text-sm text-moss">
          Only currencies and tokens that Kiwi has checked. The start page also shows the ones you
          added.
        </p>
      )}
    </Screen>
  );
}

function Row({ holding, total }: { readonly holding: HoldingView; readonly total: number }) {
  const { symbol, network, isTest, amount, usd } = holding;
  const share = usd === null || total === 0 ? 0 : (Number(usd) / total) * 100;
  return (
    <li className="border-t border-line py-3 last:border-b">
      <div className="flex items-baseline justify-between gap-4">
        <span className="min-w-0 truncate">
          <span className="font-medium">{symbol}</span>{' '}
          <span className="text-sm text-moss">{network}</span>
        </span>
        <span className="shrink-0">
          {usd === null ? (
            <span className="text-sm text-moss">
              {isTest ? 'Worth nothing' : 'Price unavailable'}
            </span>
          ) : (
            dollars(Number(usd))
          )}
        </span>
      </div>
      <div className="flex items-baseline justify-between gap-4 text-sm text-moss">
        <span title={amount}>{`${shortAmount(amount)} ${symbol}`}</span>
        {usd !== null && <span>{describeShare(share)}</span>}
      </div>
      {/* The text next to it says the same. */}
      {usd !== null && (
        <div aria-hidden="true" className="mt-2 h-1.5 bg-line">
          <div className="h-full min-w-px bg-kiwi" style={{ width: `${share.toFixed(2)}%` }} />
        </div>
      )}
    </li>
  );
}

const describeShare = (share: number) =>
  share > 0 && share < 1 ? 'Less than 1%' : `${Math.round(share).toString()}%`;

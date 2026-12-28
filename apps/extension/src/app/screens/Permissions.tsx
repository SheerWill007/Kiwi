import { cn, Notice } from '@kiwi-wallet/ui';
import { useNavigate } from 'react-router';

import type { ApprovalView } from '../../protocol.ts';
import { Exact } from '../address.tsx';
import { useAnswer } from '../answers.ts';
import { send } from '../client.ts';
import { Form, Submit } from '../Form.tsx';
import { Screen } from '../layout.tsx';
import { short } from '../numbers.ts';
import { useOpenWallet, useWallet } from '../wallet.ts';
import { NeedsServer, SwitchTo } from './Services.tsx';

const TITLE = 'Who may spend your tokens';

export function Permissions() {
  const isConnected = useOpenWallet().services?.isConnected;
  return isConnected ? <List /> : <NeedsServer title={TITLE} />;
}

function List() {
  const { answer, hasFailed } = useAnswer('getApprovals', {}, { followsWallet: true });
  const since = answer && new Date(answer.since).toLocaleDateString('en-GB');
  return (
    <Screen
      title={TITLE}
      back="/settings"
      intro={
        since === undefined
          ? 'Apps ask for this when you trade or lend a token with them.'
          : `Apps ask for this when you trade or lend a token with them. The server knows what you allowed since ${since}, not before.`
      }
    >
      {hasFailed && <Notice>The server does not answer. This list may be out of date.</Notice>}
      <Unreachable chainIds={answer?.unreachable ?? []} />
      {answer && answer.approvals.length > 0 ? (
        <ul>
          {answer.approvals.map((approval) => (
            <Row
              key={`${String(approval.chainId)} ${approval.token.address} ${approval.spender}`}
              approval={approval}
            />
          ))}
        </ul>
      ) : (
        <p className="text-moss">
          {answer ? 'Nobody, as far as the server knows.' : hasFailed ? 'Unknown' : '…'}
        </p>
      )}
    </Screen>
  );
}

function Row({ approval }: { readonly approval: ApprovalView }) {
  const navigate = useNavigate();
  const { network } = useOpenWallet();
  const { chainId, token, spender, amount, isUnlimited, approvedAt } = approval;
  return (
    <li className="flex flex-col items-start gap-2.5 border-t border-line py-4 last:border-b">
      <p>
        <span className="font-medium">{token.symbol}</span>{' '}
        <span className="text-moss">on {approval.network}</span>
        <span className={cn('block text-sm', isUnlimited ? 'text-amber' : 'text-moss')}>
          {isUnlimited
            ? 'All of it, now and later'
            : `Up to ${short(amount)} ${token.symbol} in total`}
          {`, since ${new Date(approvedAt).toLocaleDateString('en-GB')}`}
        </span>
      </p>
      <Exact text={spender} perLine={5} />
      {chainId === network ? (
        <Form
          className="flex flex-col items-start gap-3"
          onSubmit={async () => {
            const wish = { token: token.address, spender };
            useWallet.setState({ review: await send('prepareRevoke', wish) });
            await navigate('/send/review');
          }}
        >
          <Submit variant="secondary" size="small" busy="Checking…">
            Take it back
          </Submit>
        </Form>
      ) : (
        <div className="-ml-3">
          <SwitchTo chainId={chainId} name={approval.network} />
        </div>
      )}
    </li>
  );
}

/** Names the networks that did not answer the server. */
export function Unreachable({ chainIds }: { readonly chainIds: readonly number[] }) {
  const { networks } = useOpenWallet();
  const names = networks.flatMap(({ chainId, name }) => (chainIds.includes(chainId) ? [name] : []));
  if (names.length === 0) return null;
  return <Notice>No answer from {names.join(', ')}, so what belongs there is missing here.</Notice>;
}

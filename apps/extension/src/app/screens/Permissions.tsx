import { cn, Exact, Notice, shortAddress, shortAmount } from '@kiwi-wallet/ui';
import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';

import type { ApprovalView, NftPermissionView, Review } from '../../protocol.ts';
import { useAnswer } from '../answers.ts';
import { send } from '../client.ts';
import { Form, Submit } from '../Form.tsx';
import { Screen } from '../layout.tsx';
import { useNetwork } from '../network.tsx';
import { shortId } from '../nfts.ts';
import { useOpenWallet, useWallet } from '../wallet.ts';
import { Looking, Part } from './parts.tsx';
import { SwitchTo } from './Services.tsx';

/** Everybody who could take something without asking, because the user has allowed it once. */
export function Permissions() {
  const isConnected = useOpenWallet().services?.isConnected ?? false;
  const { name } = useNetwork();
  return (
    <Screen
      title="Permissions you gave"
      back="/settings"
      intro="Apps ask for a permission when you trade or lend with them. It stays until you take it back, even if you never use that app again."
    >
      <Part title="For tokens">{isConnected ? <ForTokens /> : <NoServer />}</Part>
      <Part title={`For NFTs on ${name}`}>
        <ForNfts />
      </Part>
    </Screen>
  );
}

const NoServer = () => (
  <p className="text-moss">
    A blockchain has no list of them. The optional server can keep one.{' '}
    <Link to="/services" className="text-kiwi underline underline-offset-4">
      See what that is
    </Link>
  </p>
);

function ForTokens() {
  const { answer, hasFailed } = useAnswer('getApprovals', {}, { followsWallet: true });
  return (
    <>
      {hasFailed && <Notice>The server does not answer. This list may be out of date.</Notice>}
      <Unreachable chainIds={answer?.unreachable ?? []} />
      {answer && answer.approvals.length > 0 ? (
        <ul>
          {answer.approvals.map((approval) => (
            <Token
              key={`${String(approval.chainId)} ${approval.token.address} ${approval.spender}`}
              approval={approval}
            />
          ))}
        </ul>
      ) : (
        <p>{answer ? 'None, as far as the server knows.' : hasFailed ? 'Unknown' : '…'}</p>
      )}
      {answer && (
        <p className="text-sm text-moss">
          The server knows what you allowed since{' '}
          {new Date(answer.since).toLocaleDateString('en-GB')}, not before.
        </p>
      )}
    </>
  );
}

/** One permission: what for, how much, and who has it. */
const Row = ({
  title,
  place,
  limit,
  isUnlimited,
  who,
  note,
  children,
}: {
  readonly title: string;
  readonly place?: string;
  readonly limit: string;
  readonly isUnlimited: boolean;
  readonly who: string;
  readonly note?: ReactNode;
  readonly children: ReactNode;
}) => (
  <li className="flex flex-col items-start gap-2.5 border-t border-line py-4 last:border-b">
    <p className="break-words">
      <span className="font-medium">{title}</span>
      {place !== undefined && <span className="text-moss"> on {place}</span>}
      <span className={cn('block text-sm', isUnlimited ? 'text-amber' : 'text-moss')}>{limit}</span>
    </p>
    {note}
    <Exact text={who} perLine={5} />
    {children}
  </li>
);

/** Prepares the transaction that ends a permission, and shows it. */
function TakeBack({
  what,
  who,
  prepare,
}: {
  readonly what: string;
  readonly who: string;
  readonly prepare: () => Promise<Review>;
}) {
  const navigate = useNavigate();
  return (
    <Form
      className="flex flex-col items-start gap-3"
      onSubmit={async () => {
        useWallet.setState({ review: await prepare() });
        await navigate('/send/review');
      }}
    >
      <Submit
        variant="secondary"
        size="small"
        busy="Checking…"
        aria-label={`Take it back: ${what}, ${who}`}
      >
        Take it back
      </Submit>
    </Form>
  );
}

function Token({ approval }: { readonly approval: ApprovalView }) {
  const { network } = useOpenWallet();
  const { chainId, token, spender, amount, isUnlimited, approvedAt } = approval;
  const limit = isUnlimited
    ? 'All of it, now and later'
    : `Up to ${shortAmount(amount)} ${token.symbol} in total`;
  return (
    <Row
      title={token.symbol}
      place={approval.network}
      limit={`${limit}, since ${new Date(approvedAt).toLocaleDateString('en-GB')}`}
      isUnlimited={isUnlimited}
      who={spender}
    >
      {chainId === network ? (
        <TakeBack
          what={token.symbol}
          who={shortAddress(spender)}
          prepare={() => send('prepareRevoke', { token: token.address, spender })}
        />
      ) : (
        <div className="-ml-3">
          <SwitchTo chainId={chainId} name={approval.network} />
        </div>
      )}
    </Row>
  );
}

/** Names the networks that did not answer the server. */
export function Unreachable({ chainIds }: { readonly chainIds: readonly number[] }) {
  const { networks } = useOpenWallet();
  const names = networks.flatMap(({ chainId, name }) => (chainIds.includes(chainId) ? [name] : []));
  if (names.length === 0) return null;
  return <Notice>No answer from {names.join(', ')}, so what belongs there is missing here.</Notice>;
}

function ForNfts() {
  const { name } = useNetwork();
  const { answer, hasFailed } = useAnswer('getNftPermissions', {}, { followsWallet: true });
  if (!answer) {
    return hasFailed ? (
      <Notice>Kiwi could not ask {name}. Please try again later.</Notice>
    ) : (
      <Looking>Asking {name} who may take them.</Looking>
    );
  }
  const { permissions, collections, marketplaces, source } = answer;
  return (
    <>
      {hasFailed && <Notice>Kiwi could not ask again, so this may be out of date.</Notice>}
      {source === 'failed' && (
        <Notice>The server does not answer, so collections may be missing here.</Notice>
      )}
      {permissions.length > 0 ? (
        <ul>
          {permissions.map((permission) => {
            const { contract, id, operator } = permission;
            return <Collection key={`${contract} ${id} ${operator}`} permission={permission} />;
          })}
        </ul>
      ) : (
        <p>
          {collections === 0
            ? `Your gallery on ${name} is empty, so there was nothing to ask about.`
            : 'None that Kiwi knows of.'}
        </p>
      )}
      {collections > 0 && (
        <p className="text-sm text-moss">
          A blockchain has no list of these, so Kiwi has asked{' '}
          {collections === 1
            ? 'the collection in your gallery'
            : `the ${collections.toLocaleString('en')} collections in your gallery`}{' '}
          about {listNames(marketplaces)}, and about everybody whom you allowed something with Kiwi.
          Others can be missing here.
        </p>
      )}
    </>
  );
}

const listNames = (names: readonly string[]) =>
  new Intl.ListFormat('en-GB', { type: 'conjunction' }).format(names);

function Collection({ permission }: { readonly permission: NftPermissionView }) {
  const { contract, collection, id, operator, marketplace, isBroken } = permission;
  const title = collection || `Collection ${shortAddress(contract)}`;
  return (
    <Row
      title={title}
      limit={
        id === ''
          ? 'Everything in it, now and later'
          : `Only the item with the number ${shortId(id)}`
      }
      isUnlimited={id === ''}
      who={operator}
      note={
        <>
          {isBroken && (
            <Notice>
              Thieves have found a way to use this contract. Take the permission back, even if you
              still use that marketplace.
            </Notice>
          )}
          {marketplace !== null && <p className="text-sm">{marketplace}, with this contract:</p>}
        </>
      }
    >
      <TakeBack
        what={id === '' ? title : `${title} #${shortId(id)}`}
        who={marketplace ?? shortAddress(operator)}
        prepare={() => send('prepareNftRevoke', { contract, id, operator })}
      />
    </Row>
  );
}

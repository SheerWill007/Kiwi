import { Button, Checkbox, Field, Input, Select, shortAddress, shortAmount } from '@kiwi-wallet/ui';
import { type ComponentProps, type ReactNode, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';

import type { Review } from '../../protocol.ts';
import { useActivity, useAnswer, usePrices } from '../answers.ts';
import { Cautions } from '../cautions.tsx';
import { send } from '../client.ts';
import { TextField } from '../fields.tsx';
import { Form, Submit, useFieldError } from '../Form.tsx';
import { Screen } from '../layout.tsx';
import { useNetwork } from '../network.tsx';
import { about } from '../numbers.ts';
import { Value } from '../value.tsx';
import { request, useOpenWallet, useWallet } from '../wallet.ts';
import {
  CollectionFact,
  Fact,
  isNobody,
  ItemFacts,
  nameItems,
  nameObject,
  Person,
} from './parts.tsx';

const ALL = 'all';

export function Send() {
  const navigate = useNavigate();
  const { accounts, selected } = useOpenWallet();
  const { chainId, name, symbol } = useNetwork();
  const { answer: balances } = useAnswer('getBalances', {});
  const last = useWallet(({ wish }) => (wish?.chainId === chainId ? wish : undefined));
  const [to, setTo] = useState(last?.to ?? '');
  const [token, setToken] = useState(last?.token ?? '');
  const [amount, setAmount] = useState(last?.amount ?? '');
  const account = accounts.find(({ address }) => address === selected);
  return (
    <Screen
      title={`Send on ${name}`}
      windowTitle="Send"
      back="/"
      intro={`From ${account?.name ?? 'your account'}. You see everything once more before anything is sent.`}
    >
      <Form
        onSubmit={async (field) => {
          // What the list shows. A token from another network is no longer in it.
          const wish = { to, token: field('token'), amount: amount.trim().toLowerCase() };
          const review = await send('prepareTransfer', wish);
          useWallet.setState({ review, wish: { chainId, ...wish } });
          await navigate('/send/review');
        }}
      >
        <Field label="What">
          {(control) => (
            <Select
              name="token"
              value={token}
              onChange={({ target }) => {
                setToken(target.value);
              }}
              {...control}
            >
              <option value="" className="bg-panel">
                {symbol}
                {balances && `, you have ${shortAmount(balances.native)}`}
              </option>
              {balances?.tokens
                .filter(({ balance }) => balance !== '0' && balance !== null)
                .map(({ token: { address, symbol: name, isVerified }, balance }) => (
                  <option key={address} value={address} className="bg-panel">
                    {name}, you have {shortAmount(balance ?? '0')}
                    {!isVerified && ' (unverified)'}
                  </option>
                ))}
            </Select>
          )}
        </Field>
        <RecipientField value={to} onChange={setTo} />
        <AmountInput
          label="Amount"
          hint="“All” leaves only what the fee needs."
          all={ALL}
          value={amount}
          onChange={setAmount}
        />
        <Submit busy="Checking…">Continue</Submit>
      </Form>
    </Screen>
  );
}

interface ControlledProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
}

/** Who gets it. */
export const RecipientField = ({ value, onChange }: ControlledProps) => (
  <div className="flex flex-col gap-2">
    <TextField
      name="to"
      label="To"
      hint="The address of the recipient. It starts with 0x."
      value={value}
      onChange={({ target }) => {
        onChange(target.value);
      }}
      spellCheck={false}
      autoCapitalize="none"
      className="font-mono text-sm"
    />
    <Recent onChoose={onChange} />
  </div>
);

interface AmountInputProps extends ControlledProps {
  readonly label: string;
  readonly hint: ReactNode;
  /** What "All" fills in. */
  readonly all: string;
  readonly inputMode?: ComponentProps<'input'>['inputMode'];
}

export function AmountInput({
  label,
  hint,
  all,
  inputMode = 'decimal',
  value,
  onChange,
}: AmountInputProps) {
  return (
    <Field label={label} hint={hint} error={useFieldError('amount')}>
      {(control) => (
        <span className="relative block">
          <Input
            name="amount"
            value={value}
            onChange={({ target }) => {
              onChange(target.value);
            }}
            inputMode={inputMode}
            autoComplete="off"
            spellCheck={false}
            className="pr-16"
            {...control}
          />
          <button
            type="button"
            onClick={() => {
              onChange(all);
            }}
            className="absolute inset-y-0 right-0 cursor-pointer px-4 text-sm font-medium text-moss hover:text-chalk"
          >
            All
          </button>
        </span>
      )}
    </Field>
  );
}

const MOST_RECENT = 3;

/** The user's other accounts and confirmed recipients. Choosing one is safer than copying an address. */
function Recent({ onChoose }: { readonly onChoose: (address: string) => void }) {
  const { accounts, selected } = useOpenWallet();
  const { entries = [] } = useActivity();
  const others = accounts.filter(({ address }) => address !== selected).slice(0, MOST_RECENT);
  const known = new Set<string>(accounts.map(({ address }) => address));
  const recipients = entries
    .filter(({ kind, status, recipient }) => {
      const isTransfer = kind === 'send' || kind === 'send-item';
      const isNew = isTransfer && status === 'confirmed' && !known.has(recipient);
      if (isNew) known.add(recipient);
      return isNew;
    })
    .slice(0, MOST_RECENT)
    .map(({ recipient }) => ({ address: recipient, name: shortAddress(recipient) }));
  const all = [...others, ...recipients];
  if (all.length === 0) return null;
  return (
    <ul aria-label="Addresses you know" className="-ml-3 flex flex-wrap">
      {all.map(({ address, name }) => (
        <li key={address}>
          <Button
            variant="quiet"
            size="small"
            onClick={() => {
              onChoose(address);
            }}
          >
            {name}
          </Button>
        </li>
      ))}
    </ul>
  );
}

const TITLE: Record<Review['kind'], string> = {
  send: 'Check this before you send',
  'speed-up': 'Send it again, faster',
  cancel: 'Cancel this',
  revoke: 'Take back this permission',
};
const EXPLANATION: Partial<Record<Review['kind'], string>> = {
  'speed-up':
    'This does the same as before, for a higher fee. The network takes only one of the two.',
  cancel:
    'This takes the place of the first one and does nothing. If the network is faster, the first one still happens.',
  revoke: 'This ends the permission. What has already been taken does not come back.',
};
/** Where the way back leads. */
const BACK: Record<Review['kind'], string> = {
  send: '/send',
  'speed-up': '/activity',
  cancel: '/activity',
  revoke: '/permissions',
};
const ACTION: Record<Review['kind'], string> = {
  send: 'Send now',
  'speed-up': 'Send with the higher fee',
  cancel: 'Cancel it now',
  revoke: 'Take it back',
};

/** Shows what will be signed, as the service worker read it from the finished transaction. */
export function ReviewTransfer() {
  const navigate = useNavigate();
  const prices = usePrices();
  const review = useWallet((store) => store.review);
  const { accounts } = useOpenWallet();
  const network = useNetwork();
  if (review?.chainId !== network.chainId) return <Navigate to="/send" replace />;

  const {
    id,
    kind,
    does,
    from,
    recipient,
    token,
    amount,
    symbol,
    item,
    collection,
    fee,
    highestFee,
    cautions,
  } = review;
  const nameOf = (address: string) => accounts.find((account) => account.address === address)?.name;
  const isDangerous = cautions.some((caution) => caution.isDangerous);
  return (
    <Screen
      title={TITLE[kind]}
      windowTitle="Check a transfer"
      back={item && kind === 'send' ? '/nfts/send' : BACK[kind]}
      intro={EXPLANATION[kind]}
    >
      {item && <p className="text-3xl font-medium tracking-tight break-words">{nameItems(item)}</p>}
      {(kind === 'send' || kind === 'speed-up') && (does === 'send' || amount !== '0') && (
        <p className="text-3xl font-medium tracking-tight break-words">
          {amount} <span className="text-moss">{symbol}</span>
          <Value
            prices={prices}
            amount={amount}
            token={token?.address ?? null}
            className="mt-1 tracking-normal"
          />
        </p>
      )}
      {kind !== 'cancel' && !isNobody(recipient) && (
        <Person title={whoIs(review)} address={recipient} name={nameOf(recipient)} />
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5">
        {item && <ItemFacts item={item} />}
        {collection && <CollectionFact {...collection} />}
        <Fact title="Network">{network.name}</Fact>
        <Fact title="From">{nameOf(from) ?? shortAddress(from)}</Fact>
        <Fact title="Fee">
          About {about(fee)} {network.symbol}, at most {about(highestFee)}
          <Value prices={prices} amount={fee} token={null} isFee />
        </Fact>
      </dl>
      <Cautions cautions={cautions} symbol={symbol} network={network.name} nameOf={nameOf} />
      <Form
        onSubmit={async (field) => {
          if (isDangerous && !field('sure'))
            throw new Error('If you are sure, tick the box first.');
          await request('approve', { id });
          await navigate('/activity/1', { replace: true });
        }}
      >
        {isDangerous && (
          <Checkbox name="sure" label="I checked this, and I still want to send it." />
        )}
        <Submit variant={isDangerous ? 'risk' : 'primary'} busy="Sending…">
          {ACTION[kind]}
        </Submit>
      </Form>
    </Screen>
  );
}

/** Who somebody is for a transaction. One that a website wanted can be sped up as well, so all of them occur here. */
function whoIs({ does, ...review }: Review): string {
  const what = `${review.collection ? 'take' : 'spend'} your ${nameObject(review)}`;
  if (does === 'revoke') return `May no longer ${what}`;
  if (does === 'approve') return `May ${what}`;
  return does === 'call' || does === 'create' ? 'The contract' : 'To';
}

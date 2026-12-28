import { Button, Checkbox, Field, Input, Notice, Select } from '@kiwi-wallet/ui';
import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router';

import type { Caution, Review } from '../../protocol.ts';
import { Exact, shortAddress } from '../address.tsx';
import { useActivity, useAnswer, usePrices } from '../answers.ts';
import { send } from '../client.ts';
import { TextField } from '../fields.tsx';
import { Form, Submit, useFieldError } from '../Form.tsx';
import { Screen } from '../layout.tsx';
import { useNetwork } from '../network.tsx';
import { about, short } from '../numbers.ts';
import { Value } from '../value.tsx';
import { request, useOpenWallet, useWallet } from '../wallet.ts';
import { Fact, Person } from './parts.tsx';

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
                {balances && `, you have ${short(balances.native)}`}
              </option>
              {balances?.tokens
                .filter(({ balance }) => balance !== '0' && balance !== null)
                .map(({ token: { address, symbol: name, isVerified }, balance }) => (
                  <option key={address} value={address} className="bg-panel">
                    {name}, you have {short(balance ?? '0')}
                    {!isVerified && ' (unverified)'}
                  </option>
                ))}
            </Select>
          )}
        </Field>
        <div className="flex flex-col gap-2">
          <TextField
            name="to"
            label="To"
            hint="The address of the recipient. It starts with 0x."
            value={to}
            onChange={({ target }) => {
              setTo(target.value);
            }}
            spellCheck={false}
            autoCapitalize="none"
            className="font-mono text-sm"
          />
          <Recent onChoose={setTo} />
        </div>
        <AmountField value={amount} onChange={setAmount} />
        <Submit busy="Checking…">Continue</Submit>
      </Form>
    </Screen>
  );
}

interface AmountFieldProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
}

function AmountField({ value, onChange }: AmountFieldProps) {
  return (
    <Field
      label="Amount"
      hint="“All” leaves only what the fee needs."
      error={useFieldError('amount')}
    >
      {(control) => (
        <span className="relative block">
          <Input
            name="amount"
            value={value}
            onChange={({ target }) => {
              onChange(target.value);
            }}
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            className="pr-16"
            {...control}
          />
          <button
            type="button"
            onClick={() => {
              onChange(ALL);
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
      const isNew = kind === 'send' && status === 'confirmed' && !known.has(recipient);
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
  cancel: 'Cancel this transfer',
  revoke: 'Take back this permission',
};
const EXPLANATION: Partial<Record<Review['kind'], string>> = {
  'speed-up': 'This is the same transfer with a higher fee. The network takes only one of the two.',
  cancel:
    'This takes the place of the transfer and does nothing. If the network is faster, the transfer still happens.',
  revoke:
    'This address can then no longer spend the token. What it has already taken does not come back.',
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
  cancel: 'Cancel the transfer',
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

  const { id, kind, from, recipient, token, amount, symbol, fee, highestFee, cautions } = review;
  const nameOf = (address: string) => accounts.find((account) => account.address === address)?.name;
  const isDangerous = cautions.some((caution) => caution.isDangerous);
  return (
    <Screen
      title={TITLE[kind]}
      windowTitle="Check a transfer"
      back={BACK[kind]}
      intro={EXPLANATION[kind]}
    >
      {(kind === 'send' || kind === 'speed-up') && (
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
      {kind !== 'cancel' && (
        <Person
          title={kind === 'revoke' ? `May no longer spend your ${symbol}` : 'To'}
          address={recipient}
          name={nameOf(recipient)}
        />
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5">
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

interface CautionsProps {
  readonly cautions: readonly Caution[];
  readonly symbol: string;
  readonly network: string;
  readonly nameOf: (address: string) => string | undefined;
}

function Cautions({ cautions, symbol, network, nameOf }: CautionsProps) {
  const lookalike = cautions.find((caution) => caution.kind === 'lookalike');
  if (cautions.length === 0) return null;
  return (
    <Notice>
      <ul className="flex flex-col gap-2">
        {cautions.map((caution) => (
          <li key={caution.kind}>{describe(caution, symbol, network)}</li>
        ))}
      </ul>
      {lookalike && (
        <div className="mt-3">
          <p className="text-moss">
            The one you know
            {nameOf(lookalike.of) !== undefined && `, ${String(nameOf(lookalike.of))}`}:
          </p>
          <Exact text={lookalike.of} perLine={5} />
        </div>
      )}
    </Notice>
  );
}

function describe(caution: Caution, symbol: string, network: string): string {
  switch (caution.kind) {
    case 'token-contract':
      return 'This is the address of a token itself, not of a person. Tokens sent there are lost.';
    case 'burn':
      return 'Nobody has the key to this address. Whatever you send there is gone.';
    case 'lookalike':
      return 'This address looks like one you know, but it is another one. Scammers make such addresses on purpose. Compare every character.';
    case 'imitation':
      return `This token calls itself ${symbol}, but it is not the real ${caution.of}.`;
    case 'contract':
      return 'The recipient is a program, not a person. Make sure that it can handle what you send.';
    case 'unused':
      return `Nobody has used this address on ${network} yet. Make sure that the recipient expects it on this network.`;
    case 'first-time':
      return 'You have not sent anything to this address before. Compare it with the one you were given.';
    case 'less':
      return `The recipient gets only ${caution.received} ${symbol}, because this token keeps a part.`;
    case 'unverified':
      return 'Kiwi does not know this token. Its name can be made up.';
    case 'high-fee':
      return 'The fee is higher than the amount.';
    case 'unusual-fee':
      return `This fee is far higher than usual. Either ${network} is very busy, or the server that Kiwi asked is lying.`;
  }
}

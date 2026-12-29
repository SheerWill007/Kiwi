import {
  BUILT_IN,
  checkRecipient,
  formatAmount,
  getBalances,
  listTokens,
  parseAmount,
  transferContent,
} from '@kiwi-wallet/blockchain-sdk';
import {
  AccountRing,
  Button,
  Exact,
  Field,
  Input,
  Notice,
  Select,
  shortAddress,
  shortAmount,
} from '@kiwi-wallet/ui';
import { type SubmitEvent, useCallback, useEffect, useState } from 'react';

import { askThrough, explain, type Provider } from './kiwi.ts';

const NATIVE_DECIMALS = 18;
const BALANCES_EVERY = 15_000;
const RESULTS_EVERY = 4_000;

type Network = (typeof BUILT_IN)[number];
type Address = ReturnType<typeof checkRecipient>;

/** Something of the account, in the currency of the network or a token. */
interface Holding {
  /** Empty for the currency of the network. */
  readonly address: Address | '';
  readonly symbol: string;
  readonly name: string;
  readonly decimals: number;
  /** An exact decimal number. `null` if it could not be read, which does not mean that there is nothing. */
  readonly amount: string | null;
}

interface Sent {
  readonly hash: string;
  readonly text: string;
  readonly status: 'Waiting' | 'Confirmed' | 'Failed';
}

interface AccountProps {
  readonly kiwi: Provider;
  readonly account: string;
  readonly chainId: number;
}

/** The account that the user has chosen for this site. Every answer and every signature comes from the extension. */
export function Account({ kiwi, account, chainId }: AccountProps) {
  const network = BUILT_IN.find((one) => one.chainId === chainId);
  const [problem, setProblem] = useState<string>();
  const ask = (method: string, params: readonly unknown[]) => {
    setProblem(undefined);
    kiwi.request({ method, params }).catch((error: unknown) => {
      setProblem(explain(error));
    });
  };
  return (
    <main className="flex max-w-xl flex-col gap-10 py-12">
      <div className="flex flex-col gap-6">
        <h1 className="text-4xl leading-[1.1] font-medium tracking-tight">Your account</h1>
        <div className="flex items-start gap-4">
          <AccountRing address={account} className="size-14" />
          <div>
            <Exact text={account} perLine={5} />
            <p className="mt-1 text-sm text-moss">To show this site another one, open Kiwi.</p>
          </div>
        </div>
        <div className="flex flex-wrap items-end gap-4">
          <Field label="Network">
            {(control) => (
              <Select
                value={chainId}
                onChange={({ target }) => {
                  const wanted = `0x${Number(target.value).toString(16)}`;
                  ask('wallet_switchEthereumChain', [{ chainId: wanted }]);
                }}
                {...control}
              >
                {!network && <option value={chainId}>Chain ID {chainId}</option>}
                {BUILT_IN.map((one) => (
                  <option key={one.chainId} value={one.chainId} className="bg-panel">
                    {one.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Button
            variant="secondary"
            onClick={() => {
              ask('wallet_revokePermissions', [{ eth_accounts: {} }]);
            }}
          >
            Disconnect
          </Button>
        </div>
        {problem !== undefined && <p role="alert">{problem}</p>}
      </div>
      {network ? (
        <Money kiwi={kiwi} account={checkRecipient(account)} network={network} />
      ) : (
        <Notice>
          This site does not know the network that Kiwi uses here. Choose another one.
        </Notice>
      )}
    </main>
  );
}

/** Everything that the account owns on a network: its currency, and the tokens that Kiwi has checked. */
async function readHoldings(kiwi: Provider, account: Address, network: Network) {
  const tokens = listTokens({}, network.chainId);
  const addresses = tokens.map(({ address }) => address);
  const { native, tokens: amounts } = await getBalances(askThrough(kiwi), account, addresses);
  const { symbol, name } = network;
  const own = { address: '', symbol, name, decimals: NATIVE_DECIMALS } as const;
  return [
    { ...own, amount: formatAmount(native, NATIVE_DECIMALS) },
    ...tokens.flatMap((token, at): Holding[] => {
      const amount = amounts[at] ?? null;
      if (amount === 0n) return [];
      return [{ ...token, amount: amount === null ? null : formatAmount(amount, token.decimals) }];
    }),
  ];
}

/** What the account owns now. `refresh` asks again, and so does the time. */
function useHoldings(kiwi: Provider, account: Address, network: Network) {
  const [holdings, setHoldings] = useState<readonly Holding[]>();
  const [hasFailed, setFailed] = useState(false);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let isCurrent = true;
    const look = () => {
      readHoldings(kiwi, account, network).then(
        (found) => {
          if (!isCurrent) return;
          setHoldings(found);
          setFailed(false);
        },
        () => {
          if (isCurrent) setFailed(true);
        },
      );
    };
    look();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') look();
    }, BALANCES_EVERY);
    return () => {
      isCurrent = false;
      clearInterval(timer);
    };
  }, [kiwi, account, network, round]);
  const refresh = useCallback(() => {
    setRound((before) => before + 1);
  }, []);
  return { holdings, hasFailed, refresh };
}

/** What became of the transactions that were sent from here. */
function useSent(kiwi: Provider, onResult: () => void) {
  const [sent, setSent] = useState<readonly Sent[]>([]);
  const waiting = sent.filter(({ status }) => status === 'Waiting').map(({ hash }) => hash);
  const key = waiting.join();
  useEffect(() => {
    if (key === '') return;
    const look = async (hash: string) => {
      const params = [hash];
      const receipt = await kiwi.request({ method: 'eth_getTransactionReceipt', params });
      if (typeof receipt !== 'object' || receipt === null) return;
      const hasWorked = 'status' in receipt && receipt.status === '0x1';
      const status = hasWorked ? 'Confirmed' : 'Failed';
      setSent((all) => all.map((one) => (one.hash === hash ? { ...one, status } : one)));
      onResult();
    };
    const lookAtAll = () => {
      for (const hash of key.split(',')) look(hash).catch(() => undefined);
    };
    lookAtAll();
    const timer = setInterval(lookAtAll, RESULTS_EVERY);
    return () => {
      clearInterval(timer);
    };
  }, [kiwi, key, onResult]);
  const add = (hash: string, text: string) => {
    setSent((all) => [{ hash, text, status: 'Waiting' }, ...all]);
  };
  return { sent, add };
}

interface MoneyProps {
  readonly kiwi: Provider;
  readonly account: Address;
  readonly network: Network;
}

function Money({ kiwi, account, network }: MoneyProps) {
  const { holdings, hasFailed, refresh } = useHoldings(kiwi, account, network);
  const { sent, add } = useSent(kiwi, refresh);
  return (
    <>
      <section aria-labelledby="owned" className="flex flex-col gap-2">
        <h2 id="owned" className="text-lg font-medium">
          On {network.name}
        </h2>
        {network.isTest && <p className="text-sm text-moss">Test money, worth nothing</p>}
        {hasFailed && <Notice>No server of this network answers Kiwi right now.</Notice>}
        {holdings ? (
          <ul>
            {holdings.map(({ address, symbol, name, amount }) => (
              <li
                key={address}
                className="flex items-baseline justify-between gap-4 border-t border-line py-2.5 last:border-b"
              >
                <span>
                  <span className="font-medium">{symbol}</span>{' '}
                  <span className="text-sm text-moss">{name}</span>
                </span>
                <span title={amount ?? undefined} className="text-lg">
                  {amount === null ? 'Unknown' : shortAmount(amount)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          !hasFailed && <p className="text-moss">…</p>
        )}
      </section>
      {holdings && (
        <Send
          kiwi={kiwi}
          account={account}
          holdings={holdings.filter(({ amount }) => amount !== null)}
          onSent={add}
        />
      )}
      {sent.length > 0 && (
        <section aria-labelledby="sent" className="flex flex-col gap-2">
          <h2 id="sent" className="text-lg font-medium">
            Sent from here
          </h2>
          <ul>
            {sent.map(({ hash, text, status }) => (
              <li
                key={hash}
                className="flex justify-between gap-4 border-t border-line py-2.5 last:border-b"
              >
                <span>{text}</span>
                <span role="status" className="text-moss">
                  {status}
                </span>
              </li>
            ))}
          </ul>
          <p className="text-sm text-moss">
            This list is gone when you leave. Kiwi keeps everything that you have sent.
          </p>
        </section>
      )}
    </>
  );
}

interface SendProps {
  readonly kiwi: Provider;
  readonly account: Address;
  readonly holdings: readonly Holding[];
  readonly onSent: (hash: string, text: string) => void;
}

/** Only fills in the question. Kiwi checks everything again, shows it and asks. */
function Send({ kiwi, account, holdings, onSent }: SendProps) {
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  async function send(form: HTMLFormElement) {
    const fields = new FormData(form);
    const read = (name: string) => {
      const value = fields.get(name);
      return typeof value === 'string' ? value : '';
    };
    const what = holdings.find(({ address }) => address === read('what')) ?? holdings[0];
    if (!what) return;
    const recipient = checkRecipient(read('to'));
    const amount = parseAmount(read('amount'), what.decimals);
    const { address, symbol } = what;
    const token = address === '' ? null : { address };
    const { to, value, data } = transferContent(recipient, token, amount);
    const wish = { from: account, to, value: `0x${value.toString(16)}`, data };
    const hash = await kiwi.request({ method: 'eth_sendTransaction', params: [wish] });
    if (typeof hash !== 'string') throw new Error('Kiwi gave no answer that makes sense.');
    onSent(hash, `${formatAmount(amount, what.decimals)} ${symbol} to ${shortAddress(recipient)}`);
    form.reset();
  }
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isBusy) return;
    setBusy(true);
    setProblem(undefined);
    send(event.currentTarget)
      .catch((error: unknown) => {
        setProblem(explain(error));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <section aria-labelledby="send" className="flex flex-col gap-4">
      <h2 id="send" className="text-lg font-medium">
        Send
      </h2>
      <form noValidate onSubmit={submit} className="flex flex-col gap-5">
        <Field label="What">
          {(control) => (
            <Select name="what" {...control}>
              {holdings.map(({ address, symbol }) => (
                <option key={address} value={address} className="bg-panel">
                  {symbol}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="To" hint="The address of the recipient. It starts with 0x.">
          {(control) => (
            <Input
              name="to"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              className="font-mono text-sm"
              {...control}
            />
          )}
        </Field>
        <Field label="Amount">
          {(control) => (
            <Input
              name="amount"
              autoComplete="off"
              inputMode="decimal"
              spellCheck={false}
              {...control}
            />
          )}
        </Field>
        <Button type="submit" aria-disabled={isBusy || undefined} className="self-start">
          <span aria-live="polite">
            {isBusy ? 'Look at the window of Kiwi…' : 'Continue in Kiwi'}
          </span>
        </Button>
        {problem !== undefined && <p role="alert">{problem}</p>}
      </form>
    </section>
  );
}

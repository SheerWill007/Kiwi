import { Checkbox, cn, Field, Input, Notice } from '@kiwi-wallet/ui';
import { useEffect, useState } from 'react';

import type { TokenView } from '../../protocol.ts';
import { Exact, shortAddress } from '../address.tsx';
import { useAnswer } from '../answers.ts';
import { send } from '../client.ts';
import { Form, Submit } from '../Form.tsx';
import { Screen } from '../layout.tsx';
import { useNetwork } from '../network.tsx';
import { ask, request, useOpenWallet, useWallet } from '../wallet.ts';

const isAddress = (text: string) => /^0x[0-9a-f]{40}$/i.test(text);

/** The tokens of the network in use. One field finds those in the list, and new ones by their address. */
export function Tokens() {
  const { name } = useNetwork();
  // Every change of the wallet brings a new state, also when a token was added or hidden.
  const state = useWallet((store) => store.state);
  const [tokens, setTokens] = useState<readonly TokenView[]>();
  const [text, setText] = useState('');

  useEffect(() => {
    let isCurrent = true;
    send('getTokens', {}).then(
      (found) => {
        if (isCurrent) setTokens(found);
      },
      // The wallet was locked in the meantime, and the page already says so.
      () => undefined,
    );
    return () => {
      isCurrent = false;
    };
  }, [state]);

  const wanted = text.trim().toLowerCase();
  const found = tokens?.filter((token) =>
    [token.symbol, token.name, token.address].some((part) => part.toLowerCase().includes(wanted)),
  );
  return (
    <Screen
      title={`Tokens on ${name}`}
      windowTitle="Tokens"
      back="/"
      intro="Kiwi shows the ones you tick here, as soon as you own some."
    >
      <Field label="Find a token" hint="By name, or paste the address of any other token.">
        {(control) => (
          <Input
            type="search"
            name="search"
            value={text}
            onChange={({ target }) => {
              setText(target.value);
            }}
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="none"
            {...control}
          />
        )}
      </Field>
      {found && found.length > 0 && (
        <ul aria-label="Tokens">
          {found.map((token) => (
            <li key={token.address} className="border-t border-line py-2 last:border-b">
              <Checkbox
                className="items-center"
                checked={!token.isHidden}
                onCheckedChange={(isShown) => {
                  ask('hideToken', { address: token.address, isHidden: !isShown });
                }}
                label={
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0">
                      <span className="font-medium">{token.symbol}</span>{' '}
                      <span
                        className={cn('text-sm', token.isVerified ? 'text-moss' : 'text-amber')}
                      >
                        {token.isVerified ? token.name : 'Unverified'}
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-sm text-moss" title={token.address}>
                      {shortAddress(token.address)}
                    </span>
                  </span>
                }
              />
            </li>
          ))}
        </ul>
      )}
      {found?.length === 0 &&
        (isAddress(text.trim()) ? (
          <NewToken
            key={wanted}
            address={text.trim()}
            onAdded={() => {
              setText('');
            }}
          />
        ) : (
          <p className="text-moss">
            Nothing on your list. You can also paste the address of the token.
          </p>
        ))}
      {!isAddress(text.trim()) && (
        <OnOtherLists
          text={text.trim()}
          known={tokens ?? []}
          onChoose={(address) => {
            setText(address);
          }}
        />
      )}
    </Screen>
  );
}

const TYPING = 300;
const MIN_LETTERS = 2;
const MOST = 8;

interface OnOtherListsProps {
  readonly text: string;
  readonly known: readonly TokenView[];
  readonly onChoose: (address: string) => void;
}

/**
 * Tokens from the lists that the optional server knows. They only help to find an address. What the token really is,
 * its contract says afterwards.
 */
function OnOtherLists({ text, known, onChoose }: OnOtherListsProps) {
  const { services } = useOpenWallet();
  const [wanted, setWanted] = useState('');
  // The server does not have to hear about every letter.
  useEffect(() => {
    const timer = setTimeout(() => {
      setWanted(text);
    }, TYPING);
    return () => {
      clearTimeout(timer);
    };
  }, [text]);
  const isOn = services !== null && wanted.length >= MIN_LETTERS;
  const { answer } = useAnswer('findListedTokens', { text: wanted }, { isOn });
  const found = answer
    ?.filter(({ address }) => !known.some((token) => token.address === address))
    .slice(0, MOST);
  if (!found || found.length === 0) return null;
  return (
    <section aria-label="On other lists" className="flex flex-col gap-2">
      <h2 className="font-medium">On other lists</h2>
      <p className="text-sm text-moss">Kiwi has not checked these. Compare the address.</p>
      <ul>
        {found.map(({ address, symbol, name, list, imitates }) => (
          <li key={address} className="border-t border-line last:border-b">
            <button
              type="button"
              onClick={() => {
                onChoose(address);
              }}
              className="group -mx-3 flex w-[calc(100%+1.5rem)] cursor-pointer items-baseline justify-between gap-3 rounded-sm px-3 py-2.5 text-left transition-colors duration-[120ms] hover:bg-panel"
            >
              <span className="min-w-0">
                <span className="font-medium group-hover:text-kiwi">{symbol}</span>{' '}
                <span className={cn('text-sm', imitates === null ? 'text-moss' : 'text-amber')}>
                  {imitates === null ? name : `Not the real ${imitates}`}
                </span>
                {list !== null && <span className="block text-sm text-moss">{list}</span>}
              </span>
              <span className="shrink-0 font-mono text-sm text-moss">{shortAddress(address)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function NewToken({
  address,
  onAdded,
}: {
  readonly address: string;
  readonly onAdded: () => void;
}) {
  const [token, setToken] = useState<TokenView & { imitates: string | null }>();
  if (!token) {
    return (
      <Form
        onSubmit={async () => {
          setToken(await send('lookUpToken', { address }));
        }}
      >
        <Submit busy="Asking the network…">Look up this token</Submit>
      </Form>
    );
  }
  return (
    <Form
      onSubmit={async () => {
        await request('addToken', { address });
        onAdded();
      }}
    >
      <div className="flex flex-col gap-1">
        <p className="text-2xl font-medium tracking-tight">{token.symbol}</p>
        <p className="text-moss">{token.name}</p>
        <Exact text={token.address} perLine={5} />
      </div>
      <Notice>
        {token.imitates === null
          ? 'Anybody can make a token with any name. Add it only if you got its address from somebody you trust.'
          : `This is not the real ${token.imitates}. Somebody gave this token the same name.`}
      </Notice>
      <Submit variant={token.imitates === null ? 'primary' : 'risk'} busy="Adding…">
        Add {token.symbol}
      </Submit>
    </Form>
  );
}

import { Checkbox, cn, Field, Input, Notice } from '@kiwi-wallet/ui';
import { useEffect, useState } from 'react';

import type { TokenView } from '../../protocol.ts';
import { Exact, shortAddress } from '../address.tsx';
import { send } from '../client.ts';
import { Form, Submit } from '../Form.tsx';
import { Screen } from '../layout.tsx';
import { useNetwork } from '../network.tsx';
import { ask, request, useWallet } from '../wallet.ts';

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
          <p className="text-moss">Nothing in the list. Paste the address of the token instead.</p>
        ))}
    </Screen>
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

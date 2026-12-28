import { AccountRing, Button, buttonVariants, Notice } from '@kiwi-wallet/ui';
import { useEffect, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router';

import type { AccountView } from '../../protocol.ts';
import { LIMITS } from '../../protocol.ts';
import { CopyButton, Exact } from '../address.tsx';
import { send } from '../client.ts';
import { PasswordField, TextField } from '../fields.tsx';
import { Form, Submit } from '../Form.tsx';
import { Screen } from '../layout.tsx';
import { request, useOpenWallet } from '../wallet.ts';

const ORIGIN: Record<AccountView['kind'], string> = {
  phrase: 'From your recovery phrase.',
  kiwi3: 'From your recovery phrase, at the address Kiwi 3.0 used. Other wallets won’t find it.',
  imported: 'Imported with a private key. No recovery phrase brings it back.',
};

/** The account at the position in the address bar, counted from 1. */
function useAccount(): { account: AccountView | undefined; path: string } {
  const { position = '' } = useParams();
  const { accounts } = useOpenWallet();
  return { account: accounts[Number(position) - 1], path: `/accounts/${position}` };
}

export function AccountDetails() {
  const { account, path } = useAccount();
  if (!account) return <Navigate to="/accounts" replace />;
  const { address, name, kind } = account;
  return (
    <Screen title={name} windowTitle="Account" back="/accounts">
      <div className="flex flex-col items-start gap-3">
        <div className="flex items-center gap-4">
          <AccountRing address={address} className="size-14" />
          <p className="text-sm text-moss">{ORIGIN[kind]}</p>
        </div>
        <Exact text={address} perLine={5} />
        <CopyButton text={address}>Copy address</CopyButton>
      </div>
      <Form
        // A new key starts the field over with the saved name.
        key={name}
        className="flex flex-col gap-4"
        onSubmit={async (field) => {
          await request('renameAccount', { address, name: field('name') });
        }}
      >
        <TextField name="name" label="Name" defaultValue={name} maxLength={LIMITS.nameLength} />
        <Submit variant="secondary" busy="Saving…" className="self-start">
          Save name
        </Submit>
      </Form>
      <Link
        to={`${path}/key`}
        className="self-start text-sm text-moss underline underline-offset-4 hover:text-chalk"
      >
        Show the private key
      </Link>
    </Screen>
  );
}

/** Long enough to copy a key, short enough to forget about it. */
const SHOWN_FOR = 60_000;

export function ShowPrivateKey() {
  const { account, path } = useAccount();
  const [key, setKey] = useState<string>();

  useEffect(() => {
    if (key === undefined) return;
    const timer = setTimeout(() => {
      setKey(undefined);
    }, SHOWN_FOR);
    return () => {
      clearTimeout(timer);
    };
  }, [key]);

  if (!account) return <Navigate to="/accounts" replace />;
  const { address, name } = account;
  return (
    <Screen title={`Private key of ${name}`} windowTitle="Private key" back={path}>
      <Notice>
        Whoever has this key can take everything in this account. Nobody needs it to help you.
      </Notice>
      {key === undefined ? (
        <Form
          onSubmit={async (field) => {
            setKey(await send('revealPrivateKey', { address, password: field('password') }));
          }}
        >
          <PasswordField />
          <Submit busy="Checking…">Show the key</Submit>
        </Form>
      ) : (
        <>
          <div className="border border-line p-4">
            <Exact text={key} perLine={4} />
          </div>
          <p className="text-sm text-moss">
            Kiwi hides it again after a minute. A copied key stays in your clipboard. Copy something
            else when you are done, and clear the clipboard history if you use one.
          </p>
          <div className="flex flex-wrap gap-3">
            <CopyButton text={key}>Copy key</CopyButton>
            <Button
              variant="quiet"
              size="small"
              onClick={() => {
                setKey(undefined);
              }}
            >
              Hide it
            </Button>
            <Link to={path} className={buttonVariants({ variant: 'quiet', size: 'small' })}>
              Done
            </Link>
          </div>
        </>
      )}
    </Screen>
  );
}

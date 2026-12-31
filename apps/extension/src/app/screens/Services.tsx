import { Button, Checkbox, Notice } from '@kiwi-wallet/ui';
import { type ReactNode, useEffect, useState } from 'react';
import { Link } from 'react-router';

import type { NotificationChoice, ServicesView } from '../../protocol.ts';
import { useAnswer } from '../answers.ts';
import { send } from '../client.ts';
import { ServerField } from '../fields.tsx';
import { Form, Submit } from '../Form.tsx';
import { Screen } from '../layout.tsx';
import { askForMessages, canShowMessages } from '../messages.ts';
import { request, useOpenWallet } from '../wallet.ts';

/** The one optional server. Kiwi asks none until somebody has entered an address here. */
export function Services() {
  const { services } = useOpenWallet();
  return services ? <Connected services={services} /> : <Connect />;
}

function useAccountName() {
  const { accounts, selected } = useOpenWallet();
  return accounts.find(({ address }) => address === selected)?.name ?? 'this account';
}

function Connect() {
  const name = useAccountName();
  return (
    <Screen
      title="Optional server"
      back="/settings"
      intro="Kiwi sends and receives without one. With one, it also shows prices, payments that arrive, your NFTs, and who may spend your tokens."
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-3">
        <dt className="text-moss">It learns</dt>
        <dd>The address of the account you connect, and your IP address.</dd>
        <dt className="text-moss">It may pass on</dt>
        <dd>The address, to a company that knows who owns which NFT. Not your IP address.</dd>
        <dt className="text-moss">It never gets</dt>
        <dd>A key, your recovery phrase or your password. It can’t move money.</dd>
      </dl>
      <Form
        onSubmit={async (field) => {
          await request('connectServices', { server: field('server') });
        }}
      >
        <ServerField hint="There is no public server of Kiwi yet. Enter your own, or one of somebody you trust." />
        <Submit busy="Connecting…">Connect {name}</Submit>
      </Form>
    </Screen>
  );
}

function Connected({ services }: { readonly services: ServicesView }) {
  const { hasPhrase } = useOpenWallet();
  const { host, isConnected, syncedAt } = services;
  return (
    <Screen
      title="Optional server"
      back="/settings"
      intro={`Kiwi asks ${host} for prices, payments, permissions and NFTs. Everything else works without it.`}
    >
      <Account isConnected={isConnected} />
      {isConnected && <Messages />}
      {hasPhrase && <Names syncedAt={syncedAt} />}
      <Leave />
    </Screen>
  );
}

const Part = ({ title, children }: { readonly title: string; readonly children: ReactNode }) => (
  <section
    aria-label={title}
    className="flex flex-col items-start gap-3 border-t border-line pt-5 text-moss"
  >
    <h2 className="font-medium text-chalk">{title}</h2>
    {children}
  </section>
);

/** A form that is only a button. */
function Action({
  action,
  busy,
  variant = 'secondary',
  children,
}: {
  readonly action: () => Promise<unknown>;
  readonly busy: string;
  readonly variant?: 'secondary' | 'quiet' | 'risk';
  readonly children: ReactNode;
}) {
  return (
    <Form
      className="flex flex-col items-start gap-3"
      onSubmit={async () => {
        await action();
      }}
    >
      <Submit variant={variant} size="small" busy={busy}>
        {children}
      </Submit>
    </Form>
  );
}

function Account({ isConnected }: { readonly isConnected: boolean }) {
  const name = useAccountName();
  return (
    <Part title={name}>
      <p>
        {isConnected
          ? 'This account is connected. The server lists its payments and permissions since the day you connected it.'
          : 'This account is not connected, so the server does not know that it is yours.'}
      </p>
      {isConnected ? (
        <Action key="leave" busy="Deleting…" action={() => request('disconnectAccount', {})}>
          Disconnect it and delete its data
        </Action>
      ) : (
        <Action key="connect" busy="Connecting…" action={() => request('connectAccount', {})}>
          Connect it
        </Action>
      )}
    </Part>
  );
}

const MESSAGES = [
  ['incoming', 'A payment arrives'],
  ['finished', 'Something you sent is finished'],
  ['approvals', 'Somebody may spend a token'],
] as const;
const ALL: NotificationChoice = { incoming: true, finished: true, approvals: true };

function Messages() {
  const [isAllowed, setAllowed] = useState<boolean>();
  const [changed, setChanged] = useState<NotificationChoice>();
  const [hasFailed, setFailed] = useState(false);
  const { answer, hasFailed: isSilent } = useAnswer(
    'getNotifications',
    {},
    { isOn: isAllowed === true },
  );
  const choice = changed ?? answer;

  useEffect(() => {
    void canShowMessages().then(setAllowed);
  }, []);

  const change = (next: NotificationChoice) => {
    setChanged(next);
    setFailed(false);
    send('setNotifications', next).catch(() => {
      setChanged(choice);
      setFailed(true);
    });
  };

  return (
    <Part title="Messages">
      <p>
        Your browser can tell you when something happens while Kiwi is unlocked. These messages show
        no amounts, names or addresses.
      </p>
      {isAllowed === false && (
        <Action
          busy="Asking Chrome…"
          action={async () => {
            if (!(await askForMessages())) throw new Error('Chrome does not let Kiwi do that.');
            await send('setNotifications', ALL);
            setChanged(ALL);
            setAllowed(true);
          }}
        >
          Allow messages
        </Action>
      )}
      {/* There from the start, so that nothing below moves under the mouse when the server answers. */}
      {isAllowed && (
        <div role="group" aria-label="Tell me when" className="text-chalk">
          {MESSAGES.map(([name, label]) => (
            <Checkbox
              key={name}
              label={label}
              checked={choice?.[name] ?? false}
              disabled={!choice}
              onCheckedChange={(isOn) => {
                if (choice) change({ ...choice, [name]: isOn });
              }}
            />
          ))}
        </div>
      )}
      {isSilent && !choice && <Notice>The server does not answer, so this is unknown.</Notice>}
      {hasFailed && <Notice role="alert">The server did not take this. Please try again.</Notice>}
    </Part>
  );
}

function Names({ syncedAt }: { readonly syncedAt: number | null }) {
  if (syncedAt === null) {
    return (
      <Part title="Names on all your devices">
        <p>
          Devices with the same recovery phrase can share account names, networks and tokens, and
          show each other what they are connected with. Kiwi encrypts all of it first, so the server
          can’t read it. Keys are never part of this.
        </p>
        <Action key="start" busy="Turning on…" action={() => request('startSync', {})}>
          Turn it on
        </Action>
      </Part>
    );
  }
  return (
    <Part title="Names on all your devices">
      <p role="status">
        {syncedAt === 0
          ? 'This device has not reached the others yet.'
          : `Last checked on ${new Date(syncedAt).toLocaleString('en-GB')}.`}
      </p>
      <Action key="check" busy="Checking…" action={() => request('syncNow', {})}>
        Check now
      </Action>
      <div className="-ml-3 flex flex-col items-start">
        <Action
          variant="quiet"
          busy="Stopping…"
          action={() => request('stopSync', { isEverywhere: false })}
        >
          Stop on this device
        </Action>
        <Action
          variant="quiet"
          busy="Deleting…"
          action={() => request('stopSync', { isEverywhere: true })}
        >
          Stop on all devices and delete them on the server
        </Action>
      </div>
    </Part>
  );
}

function Leave() {
  const [hasFailed, setFailed] = useState(false);
  return (
    <Part title="Stop using this server">
      <p>
        This deletes what the server has stored about your accounts, and what your devices share
        through it. Your money and your accounts stay as they are.
      </p>
      <Form
        className="flex flex-col items-start gap-3"
        onSubmit={async (field) => {
          try {
            await request('disconnectServices', { isForced: field('forced') !== '' });
          } catch (error) {
            setFailed(true);
            throw error;
          }
        }}
      >
        {hasFailed && (
          <Checkbox
            name="forced"
            className="text-chalk"
            label="The server is gone. Forget it anyway."
            hint="What it has stored may still be there."
          />
        )}
        <Submit variant="risk" size="small" busy="Deleting…">
          Disconnect and delete my data
        </Submit>
      </Form>
    </Part>
  );
}

/** For screens that need the account to be connected, in case somebody opens them without. */
export function NeedsServer({ title }: { readonly title: string }) {
  return (
    <Screen title={title} back="/settings" intro="This needs the optional server.">
      <Link to="/services" className="self-start text-kiwi underline underline-offset-4">
        See what that is
      </Link>
    </Screen>
  );
}

export const SwitchTo = ({
  chainId,
  name,
}: {
  readonly chainId: number;
  readonly name: string;
}) => (
  <Button
    variant="quiet"
    size="small"
    onClick={() => {
      request('selectNetwork', { chainId }).catch(() => undefined);
    }}
  >
    Switch to {name}
  </Button>
);

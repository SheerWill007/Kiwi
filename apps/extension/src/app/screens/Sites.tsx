import { Button, buttonVariants, Field, Notice, Select } from '@kiwi-wallet/ui';
import { type ReactNode, useState } from 'react';
import { Link, useNavigate } from 'react-router';

import type { LinkedAppView, OtherDeviceView, SiteView } from '../../protocol.ts';
import { useAnswer } from '../answers.ts';
import { send } from '../client.ts';
import { LinkField } from '../fields.tsx';
import { Form, Submit } from '../Form.tsx';
import { Screen } from '../layout.tsx';
import { siteName } from '../sites.tsx';
import { ask, request, useOpenWallet } from '../wallet.ts';

const date = (time: number) => new Date(time).toLocaleDateString('en-GB');

/** Everybody who may see an account, and how to change that. */
export function Sites() {
  const { canLink } = useOpenWallet();
  const { answer: sites } = useAnswer('getSites', {}, { followsWallet: true });
  return (
    <Screen
      title={canLink ? 'Connected websites and apps' : 'Connected websites'}
      back="/settings"
      intro="Each of them sees one account. It still has to ask you for every signature and every transaction."
    >
      {sites && sites.length > 0 ? (
        <>
          <ul>
            {sites.map((site) => (
              <Website key={site.origin} site={site} />
            ))}
          </ul>
          {sites.length > 1 && (
            <Button
              variant="secondary"
              size="small"
              className="self-start"
              onClick={() => {
                ask('disconnectAllSites', {});
              }}
            >
              Disconnect all {canLink && 'websites'}
            </Button>
          )}
        </>
      ) : (
        <p className="text-moss">
          {sites
            ? `${canLink ? 'No website.' : 'None.'} To connect one, look for “Connect” on the website itself.`
            : '…'}
        </p>
      )}
      {canLink && <LinkedApps />}
      <OtherDevices />
      <p className="text-sm text-moss">
        Disconnecting does not take back a permission to move tokens or NFTs.{' '}
        <Link to="/permissions" className="text-chalk underline underline-offset-4">
          See what you gave
        </Link>
      </p>
    </Screen>
  );
}

const Website = ({
  site: { origin, account, network, connectedAt },
}: {
  readonly site: SiteView;
}) => (
  <Connected
    name={siteName(origin)}
    account={account}
    onChoose={(address) => {
      ask('setSiteAccount', { origin, address });
    }}
    onDisconnect={() => {
      ask('disconnectSite', { origin });
    }}
  >
    On {network}, since {date(connectedAt)}
  </Connected>
);

interface ConnectedProps {
  readonly name: string;
  readonly account: string;
  readonly onChoose: (address: string) => void;
  readonly onDisconnect: () => void;
  readonly children: ReactNode;
}

function Connected({ name, account, onChoose, onDisconnect, children }: ConnectedProps) {
  const { accounts } = useOpenWallet();
  return (
    <li className="flex flex-col gap-3 border-t border-line py-4 last:border-b">
      <div>
        <p className="font-medium break-all">{name}</p>
        <p className="text-sm text-moss">{children}</p>
      </div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Field label={<span className="text-sm font-normal text-moss">Sees</span>}>
          {(control) => (
            <Select
              value={account}
              onChange={({ target }) => {
                onChoose(target.value);
              }}
              {...control}
              aria-label={`Account for ${name}`}
            >
              {accounts.map((one) => (
                <option key={one.address} value={one.address} className="bg-panel">
                  {one.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Button
          variant="secondary"
          size="small"
          aria-label={`Disconnect ${name}`}
          onClick={onDisconnect}
        >
          Disconnect
        </Button>
      </div>
    </li>
  );
}

/** Apps on a phone, in another browser or in a program of their own. */
function LinkedApps() {
  const { answer: apps } = useAnswer('getLinkedApps', {}, { followsWallet: true });
  return (
    <section aria-label="Apps outside this browser" className="flex flex-col gap-3">
      <h2 className="font-medium">Apps outside this browser</h2>
      {apps && apps.length > 0 ? (
        <ul>
          {apps.map((app) => (
            <LinkedApp key={app.topic} app={app} />
          ))}
        </ul>
      ) : (
        <p className="text-moss">
          {apps
            ? 'None. Many apps on phones and in other browsers can connect through WalletConnect.'
            : '…'}
        </p>
      )}
      <Link
        to="/sites/link"
        className={buttonVariants({ variant: 'secondary', size: 'small', className: 'self-start' })}
      >
        Connect an app
      </Link>
    </section>
  );
}

const LinkedApp = ({
  app: { topic, name, origin, account, networks, connectedAt, expiresAt, isReached },
}: {
  readonly app: LinkedAppView;
}) => (
  <Connected
    name={name || 'No name'}
    account={account}
    onChoose={(address) => {
      ask('setLinkedAppAccount', { topic, address });
    }}
    onDisconnect={() => {
      ask('unlinkApp', { topic });
    }}
  >
    {origin !== null && `Says it is ${siteName(origin)}. `}
    On {networks.join(', ')}, since {date(connectedAt)}.{' '}
    {isReached
      ? `Ends on ${date(expiresAt)}, unless you approve something for it before that.`
      : 'It has not heard yet that you said yes.'}
  </Connected>
);

/** What the user's other devices are connected with, as far as they have told. */
function OtherDevices() {
  const { services } = useOpenWallet();
  const isOn = typeof services?.syncedAt === 'number';
  const { answer, hasFailed } = useAnswer('getOtherDevices', {}, { isOn });
  /** What is right after the user has ended something. */
  const [newer, setNewer] = useState<readonly OtherDeviceView[]>();
  const devices = (newer ?? answer ?? []).filter(({ connections }) => connections.length > 0);
  if (hasFailed) {
    return (
      <Notice>
        The server does not answer, so Kiwi can’t say what your other devices are connected with.
      </Notice>
    );
  }
  if (devices.length === 0) return null;
  return (
    <section aria-label="On your other devices" className="flex flex-col gap-3">
      <h2 className="font-medium">On your other devices</h2>
      {devices.map(({ device, name, toldAt, connections }) => (
        <section key={device} aria-label={name}>
          <h3 className="mb-3 text-sm text-moss">
            {name}, as of {new Date(toldAt).toLocaleString('en-GB', SHORT)}
          </h3>
          <ul>
            {connections.map((connection) => (
              <Elsewhere
                key={connection.id}
                connection={connection}
                onDisconnect={async () => {
                  setNewer(await send('endElsewhere', { device, connection: connection.id }));
                }}
              />
            ))}
          </ul>
        </section>
      ))}
    </section>
  );
}

const SHORT = { dateStyle: 'short', timeStyle: 'short' } as const;

/** A connection that only another device has. All that can be done here is to ask that device to end it. */
function Elsewhere({
  connection: { kind, name, origin, account, since, isEnding },
  onDisconnect,
}: {
  readonly connection: OtherDeviceView['connections'][number];
  readonly onDisconnect: () => Promise<void>;
}) {
  const site = origin === null ? '' : siteName(origin);
  const title = kind === 'site' ? site : name || 'No name';
  return (
    <li className="flex flex-col gap-3 border-t border-line py-4 last:border-b">
      <div>
        <p className="font-medium break-all">{title}</p>
        <p className="text-sm text-moss">
          {kind === 'app' && site !== '' && `Says it is ${site}. `}
          Sees {account ?? 'an account that is only there'}, since {date(since)}.
          {isEnding && ' Ends as soon as that device is unlocked.'}
        </p>
      </div>
      {!isEnding && (
        <Form className="flex flex-col items-end gap-2" onSubmit={onDisconnect}>
          <Submit
            variant="secondary"
            size="small"
            busy="Disconnecting…"
            aria-label={`Disconnect ${title}`}
          >
            Disconnect
          </Submit>
        </Form>
      )}
    </li>
  );
}

/** Follows a link that an app has made. The app then asks in Kiwi's own window, like a website. */
export function FollowLink() {
  const navigate = useNavigate();
  return (
    <Screen
      title="Connect an app"
      back="/sites"
      intro="In the app, choose WalletConnect. Below the QR code, it offers to copy a link. Do that, and paste the link here."
    >
      <Notice>
        Use only a link that you have just copied yourself. Whoever sends you one wants to get into
        your wallet.
      </Notice>
      <Form
        onSubmit={async (field) => {
          await request('linkApp', { link: field('link') });
          await navigate('/sites');
        }}
      >
        <LinkField />
        <Submit busy="Asking the app…">Connect</Submit>
      </Form>
      <p className="text-sm text-moss">
        The servers of WalletConnect pass on what the app and Kiwi say to each other. They cannot
        read it, but they learn your IP address and when you use this.
      </p>
    </Screen>
  );
}

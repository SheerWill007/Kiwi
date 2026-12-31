import { Field, Notice, Select } from '@kiwi-wallet/ui';
import { useState } from 'react';
import { useNavigate } from 'react-router';

import { version } from '../../../package.json';
import { LIMITS } from '../../protocol.ts';
import { send } from '../client.ts';
import { NewPasswordFields, PasswordField, readNewPassword } from '../fields.tsx';
import { Form, Submit } from '../Form.tsx';
import { Choice, Screen } from '../layout.tsx';
import { ask, request, useOpenWallet } from '../wallet.ts';

export function Settings() {
  const { hasPhrase, backedUp, services, canLink } = useOpenWallet();
  return (
    <Screen title="Settings" back="/">
      <AutoLock />
      <ul>
        <Choice to="/settings/password" title="Change password" />
        {hasPhrase && (
          <Choice
            to={backedUp ? '/settings/phrase' : '/backup'}
            inTab
            title={backedUp ? 'Show recovery phrase' : 'Back up recovery phrase'}
          />
        )}
        <Choice to="/settings/backup" inTab title="Save a backup file">
          All your accounts in one encrypted file
        </Choice>
        {/* Chrome asks for permissions in a window of its own, and a popup would close behind it. */}
        <Choice to="/services" inTab title="Optional server">
          {services
            ? `${services.host}${services.isConnected ? '' : ', not for this account'}`
            : 'Prices, incoming payments and more. Off.'}
        </Choice>
        <Choice
          to="/sites"
          title={canLink ? 'Connected websites and apps' : 'Connected websites'}
        />
        <Choice to="/permissions" title="Permissions you gave">
          Who may take your tokens and NFTs
        </Choice>
        <Choice to="/settings/erase" title="Erase this wallet" />
      </ul>
      <p className="mt-auto text-sm text-moss">Kiwi {version}, early build, not audited</p>
    </Screen>
  );
}

const LABELS: Record<number, string> = {
  5: '5 minutes',
  15: '15 minutes',
  30: '30 minutes',
  60: '1 hour',
};

function AutoLock() {
  const { autoLockMinutes } = useOpenWallet();
  return (
    <Field
      label="Lock after"
      hint="Counts from the last time you used Kiwi. Closing the browser always locks it."
    >
      {(control) => (
        <Select
          value={autoLockMinutes}
          onChange={({ target }) => {
            ask('setAutoLock', { minutes: Number(target.value) });
          }}
          {...control}
        >
          {LIMITS.autoLockMinutes.map((minutes) => (
            <option key={minutes} value={minutes} className="bg-panel">
              {LABELS[minutes]}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

export function ChangePassword() {
  const navigate = useNavigate();
  return (
    <Screen title="Change password" back="/settings">
      <Form
        onSubmit={async (field) => {
          await request('changePassword', {
            currentPassword: field('password'),
            newPassword: readNewPassword(field),
          });
          await navigate('/settings');
        }}
      >
        <PasswordField label="Current password" />
        <NewPasswordFields />
        <p className="text-sm text-moss">
          Backup files you already saved keep opening with the old password. If someone else knows
          it, make a new wallet instead.
        </p>
        <Submit busy="Changing…">Change password</Submit>
      </Form>
    </Screen>
  );
}

/** Saves text as a file. The browser needs the address of the text a little longer than this function. */
function saveFile(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 60_000);
}

export function SaveBackup() {
  const [isSaved, setSaved] = useState(false);
  return (
    <Screen
      title="Save a backup file"
      back="/settings"
      intro="It holds all your accounts, encrypted. Keep it somewhere other than this device."
    >
      <Notice>
        The file opens with the password you have now, even after you change it. If you forget that
        password, the file is useless.
      </Notice>
      <Form
        onSubmit={async () => {
          const today = new Date().toLocaleDateString('sv');
          saveFile(await send('getBackupFile', {}), `kiwi-backup-${today}.json`);
          setSaved(true);
        }}
      >
        <Submit busy="Saving…">Save the file</Submit>
        <p role="status" className="text-sm text-moss">
          {isSaved && 'Look for it in your downloads. Kiwi never uploads it.'}
        </p>
      </Form>
    </Screen>
  );
}

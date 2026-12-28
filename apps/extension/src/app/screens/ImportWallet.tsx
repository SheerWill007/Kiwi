import { Checkbox, Field, Input } from '@kiwi-wallet/ui';

import {
  KeyField,
  NewPasswordFields,
  PasswordField,
  PhraseField,
  readNewPassword,
} from '../fields.tsx';
import { FieldError, Form, Submit, useFieldError } from '../Form.tsx';
import { Choice, Screen } from '../layout.tsx';
import { request, useWallet } from '../wallet.ts';

export function ChooseImport() {
  return (
    <Screen title="What do you have?" back="/">
      <ul>
        <Choice to="/import/phrase" title="A recovery phrase">
          12 to 24 words, from Kiwi or any other Ethereum wallet
        </Choice>
        <Choice to="/import/backup" title="A Kiwi backup file">
          The file you saved from this extension
        </Choice>
        <Choice to="/import/key" title="A private key">
          Opens one account
        </Choice>
      </ul>
    </Screen>
  );
}

export function ImportPhrase() {
  return (
    <Screen
      title="Type your recovery phrase"
      back="/import"
      intro="Kiwi asks for it only here. Whoever has these words can take everything."
    >
      <Form
        onSubmit={async (field) => {
          const password = readNewPassword(field);
          useWallet.setState({ next: field('kiwi3') ? '/accounts/add/kiwi3' : '/' });
          await request('importPhrase', { phrase: field('phrase'), password });
        }}
      >
        <PhraseField name="phrase" label="Recovery phrase" hint="Put a space between the words." />
        <Checkbox
          name="kiwi3"
          label="I used this phrase in Kiwi 3.0"
          hint="The old Kiwi used other addresses. You can find yours in the next step."
        />
        <NewPasswordFields />
        <Submit busy="Opening your wallet…">Import wallet</Submit>
      </Form>
    </Screen>
  );
}

export function ImportKey() {
  return (
    <Screen
      title="Paste your private key"
      back="/import"
      intro="It opens a single account. Whoever has this key can take everything in it."
    >
      <Form
        onSubmit={async (field) => {
          const password = readNewPassword(field);
          useWallet.setState({ next: '/' });
          await request('importPrivateKey', { privateKey: field('privateKey'), password });
        }}
      >
        <KeyField />
        <NewPasswordFields />
        <Submit busy="Opening your wallet…">Import account</Submit>
      </Form>
    </Screen>
  );
}

/** Far more than any backup needs. */
const MAX_FILE_SIZE = 4 * 1024 * 1024;

export function RestoreBackup() {
  return (
    <Screen title="Open a backup file" back="/import">
      <Form
        onSubmit={async (field, form) => {
          const input = form.elements.namedItem('backup');
          const file = input instanceof HTMLInputElement ? input.files?.[0] : undefined;
          if (!file) throw new FieldError('backup', 'Choose the file first.');
          if (file.size > MAX_FILE_SIZE)
            throw new FieldError('backup', 'This is not a Kiwi backup.');
          useWallet.setState({ next: '/' });
          await request('restoreBackup', {
            backup: await file.text(),
            password: field('password'),
          });
        }}
      >
        <BackupFileField />
        <PasswordField
          label="Password of this backup"
          hint="The one your wallet had when you saved the file."
        />
        <Submit busy="Opening your backup…">Open backup</Submit>
      </Form>
    </Screen>
  );
}

function BackupFileField() {
  return (
    <Field label="Backup file" error={useFieldError('backup')}>
      {(control) => (
        <Input
          type="file"
          name="backup"
          accept=".json,application/json"
          className="cursor-pointer file:mr-3 file:cursor-pointer file:border-0 file:bg-transparent file:font-medium file:text-kiwi"
          {...control}
        />
      )}
    </Field>
  );
}

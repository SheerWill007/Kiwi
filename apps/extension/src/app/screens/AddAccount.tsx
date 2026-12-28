import { useNavigate } from 'react-router';

import { KeyField } from '../fields.tsx';
import { Form, Submit } from '../Form.tsx';
import { Choice, Screen } from '../layout.tsx';
import { request, useOpenWallet } from '../wallet.ts';

export function AddAccount() {
  const navigate = useNavigate();
  const { hasPhrase } = useOpenWallet();
  return (
    <Screen title="Add an account" back="/accounts">
      {hasPhrase && (
        <Form
          className="flex flex-col items-start gap-3"
          onSubmit={async () => {
            await request('addAccount', {});
            await navigate('/');
          }}
        >
          <p className="text-moss">
            Your recovery phrase holds as many accounts as you like. A new one needs no extra
            backup.
          </p>
          <Submit busy="Adding…">Add the next account</Submit>
        </Form>
      )}
      <ul>
        <Choice to="/accounts/add/key" inTab title="Import a private key">
          For an account from another wallet. Your recovery phrase won’t cover it.
        </Choice>
        {hasPhrase && (
          <Choice to="/accounts/add/kiwi3" title="Find a Kiwi 3.0 account">
            If you used this phrase in the old Kiwi
          </Choice>
        )}
      </ul>
    </Screen>
  );
}

export function AddImportedAccount() {
  const navigate = useNavigate();
  return (
    <Screen
      title="Import a private key"
      back="/accounts/add"
      intro="The key is stored in your encrypted wallet. Your recovery phrase won’t bring this account back, so save a backup file afterwards."
    >
      <Form
        onSubmit={async (field) => {
          await request('addImportedAccount', { privateKey: field('privateKey') });
          await navigate('/');
        }}
      >
        <KeyField />
        <Submit busy="Importing…">Import account</Submit>
      </Form>
    </Screen>
  );
}

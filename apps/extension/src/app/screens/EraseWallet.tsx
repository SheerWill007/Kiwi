import { Notice } from '@kiwi-wallet/ui';

import { TextField } from '../fields.tsx';
import { FieldError, Form, Submit } from '../Form.tsx';
import { Screen } from '../layout.tsx';
import { request, useOpenWallet } from '../wallet.ts';

const WORD = 'erase';

const WITH_PHRASE =
  'Without your recovery phrase or a backup file whose password you know, these accounts are lost for good. Accounts you imported with a private key are not in the phrase.';
const WITHOUT_PHRASE =
  'Without the private keys or a backup file whose password you know, these accounts are lost for good.';

export function ForgotPassword() {
  return (
    <Screen
      title="Nobody can reset your password"
      back="/"
      intro="Not even Kiwi. If you have your recovery phrase, you can erase this wallet and import it again with a new password."
    >
      <EraseForm warning={WITH_PHRASE} />
    </Screen>
  );
}

export function EraseWallet() {
  const { hasPhrase } = useOpenWallet();
  return (
    <Screen
      title="Erase this wallet"
      back="/settings"
      intro="This removes the wallet from this device. Your accounts stay on their networks."
    >
      <EraseForm warning={hasPhrase ? WITH_PHRASE : WITHOUT_PHRASE} />
    </Screen>
  );
}

function EraseForm({ warning }: { readonly warning: string }) {
  return (
    <Form
      onSubmit={async (field) => {
        if (field('confirm').trim().toLowerCase() !== WORD) {
          throw new FieldError('confirm', `Type the word ${WORD}.`);
        }
        await request('eraseWallet', {});
      }}
    >
      <Notice>{warning}</Notice>
      <TextField
        name="confirm"
        label={`Type “${WORD}” to confirm`}
        spellCheck={false}
        autoCapitalize="none"
      />
      <Submit variant="risk" busy="Erasing…">
        Erase this wallet
      </Submit>
    </Form>
  );
}

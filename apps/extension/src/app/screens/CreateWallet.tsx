import { NewPasswordFields, readNewPassword } from '../fields.tsx';
import { Form, Submit } from '../Form.tsx';
import { Screen } from '../layout.tsx';
import { refresh, useWallet } from '../wallet.ts';
import { send } from '../client.ts';

export function CreateWallet() {
  return (
    <Screen
      title="Choose a password"
      back="/"
      intro="It locks the wallet on this device. Nobody can reset it, so choose one you will remember."
    >
      <Form
        onSubmit={async (field) => {
          const words = await send('createWallet', { password: readNewPassword(field) });
          useWallet.setState({ words, next: '/backup' });
          await refresh();
        }}
      >
        <NewPasswordFields />
        <Submit busy="Creating your wallet…">Create wallet</Submit>
      </Form>
    </Screen>
  );
}

import { SeedRing } from '@kiwi-wallet/ui';
import { Link } from 'react-router';

import { PasswordField } from '../fields.tsx';
import { Form, Submit } from '../Form.tsx';
import { isPopup, Screen } from '../layout.tsx';
import { request, useWallet } from '../wallet.ts';

export function Unlock() {
  const isBusy = useWallet((store) => store.isBusy);
  return (
    <Screen title="Unlock Kiwi">
      {isPopup() && <SeedRing isBusy={isBusy} className="mx-auto my-2 size-44" />}
      <Form
        onSubmit={async (field) => {
          await request('unlock', { password: field('password') });
        }}
      >
        <PasswordField autoFocus />
        <Submit busy="Unlocking…">Unlock</Submit>
        <Link to="/forgot" className="self-center text-sm text-moss hover:text-chalk">
          I forgot my password
        </Link>
      </Form>
    </Screen>
  );
}

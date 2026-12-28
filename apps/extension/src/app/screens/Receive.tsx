import { Notice, QrCode } from '@kiwi-wallet/ui';

import { CopyButton, Exact } from '../address.tsx';
import { useHistory } from '../history.ts';
import { Screen } from '../layout.tsx';
import { useNetwork } from '../network.tsx';
import { useOpenWallet } from '../wallet.ts';
import { PaymentRow } from './Payments.tsx';

const RECENT = 3;

export function Receive() {
  const { accounts, selected } = useOpenWallet();
  const { name, symbol, isTest } = useNetwork();
  const account = accounts.find(({ address }) => address === selected);
  return (
    <Screen
      title={`Receive on ${name}`}
      windowTitle="Receive"
      back="/"
      intro={`This is the address of ${account?.name ?? 'your account'}. Whoever knows it can see what the account owns, but not spend it.`}
    >
      <QrCode text={selected} label="The address as a QR code" className="size-44" />
      <div className="flex flex-col items-start gap-3">
        <Exact text={selected} perLine={5} />
        <CopyButton text={selected}>Copy address</CopyButton>
      </div>
      <Notice>
        {isTest ? (
          <p>
            Only test money belongs here. Real money sent to this address on another network does
            not show up on {name}.
          </p>
        ) : (
          <p>
            Ask the sender to use the network {name}. {symbol} and tokens on {name} arrive here.
            Anything from Bitcoin, Solana or other kinds of networks would be lost.
          </p>
        )}
      </Notice>
      <Arrived />
    </Screen>
  );
}

/** The latest payments, for somebody who is waiting for one. Only the optional server can list them. */
function Arrived() {
  const { items = [] } = useHistory();
  const isConnected = useOpenWallet().services?.isConnected;
  const arrived = items
    .flatMap((item) => ('payment' in item && item.payment.isIncoming ? [item] : []))
    .slice(0, RECENT);
  if (!isConnected) return null;
  return (
    <section aria-label="Arrived lately" className="flex flex-col gap-2" aria-live="polite">
      <h2 className="font-medium">Arrived lately</h2>
      {arrived.length === 0 ? (
        <p className="text-sm text-moss">Nothing yet. This page notices when something does.</p>
      ) : (
        <ul>
          {arrived.map(({ payment, key }) => (
            <PaymentRow key={key} payment={payment} />
          ))}
        </ul>
      )}
    </section>
  );
}

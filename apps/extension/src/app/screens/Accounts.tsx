import { AccountRing, Button, buttonVariants, Notice } from '@kiwi-wallet/ui';
import { Link } from 'react-router';

import { shortAddress } from '../address.tsx';
import { Screen, StepLink } from '../layout.tsx';
import { useNetwork } from '../network.tsx';
import { checkConnection, useOpenWallet, useWallet } from '../wallet.ts';

export function Accounts() {
  const { accounts, hasPhrase, backedUp } = useOpenWallet();
  return (
    <Screen title="Accounts">
      {hasPhrase && !backedUp && (
        <Notice>
          <p>
            Your recovery phrase isn’t written down. If you lose this device, you lose these
            accounts.
          </p>
          <StepLink
            to="/backup"
            inTab
            className="mt-2 inline-block font-medium text-kiwi underline underline-offset-4 hover:text-chalk"
          >
            Write it down now
          </StepLink>
        </Notice>
      )}
      <ConnectionProblem />
      <ul aria-label="Accounts">
        {accounts.map(({ address, name }, at) => (
          <li key={address} className="border-t border-line last:border-b">
            <Link
              to={`/accounts/${String(at + 1)}`}
              className="group -mx-3 flex items-center gap-3.5 rounded-sm px-3 py-3 transition-colors duration-[120ms] hover:bg-panel"
            >
              <AccountRing address={address} className="size-10" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium group-hover:text-kiwi">{name}</span>
                <span className="block font-mono text-sm text-moss">{shortAddress(address)}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <div className="mt-auto flex flex-col gap-4">
        <Link to="/accounts/add" className={buttonVariants({ variant: 'secondary' })}>
          Add an account
        </Link>
        <p className="text-sm text-moss">This build can’t show balances or send yet.</p>
      </div>
    </Screen>
  );
}

function ConnectionProblem() {
  const { networks } = useOpenWallet();
  const network = useNetwork();
  const hasFailed = useWallet(({ connection }) => connection === 'failed');
  if (!hasFailed) return null;
  const position = networks.indexOf(network) + 1;
  return (
    <Notice>
      <p>Kiwi can’t reach {network.name} right now. Your accounts are safe.</p>
      <div className="mt-1 -ml-3 flex flex-wrap">
        <Button variant="quiet" size="small" onClick={() => void checkConnection()}>
          Try again
        </Button>
        <Link
          to={`/networks/${String(position)}`}
          className={buttonVariants({ variant: 'quiet', size: 'small' })}
        >
          See what is wrong
        </Link>
      </div>
    </Notice>
  );
}

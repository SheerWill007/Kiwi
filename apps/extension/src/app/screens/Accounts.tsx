import { AccountRing, buttonVariants, cn } from '@kiwi-wallet/ui';
import { ChevronRightIcon } from 'lucide-react';
import { Link, useNavigate } from 'react-router';

import { shortAddress } from '../address.tsx';
import { Screen } from '../layout.tsx';
import { ask, useOpenWallet } from '../wallet.ts';

export function Accounts() {
  const navigate = useNavigate();
  const { accounts, selected } = useOpenWallet();
  return (
    <Screen title="Accounts" back="/" intro="Kiwi shows one account at a time.">
      <ul aria-label="Accounts">
        {accounts.map(({ address, name }, at) => {
          const isInUse = address === selected;
          return (
            <li key={address} className="flex items-center border-t border-line last:border-b">
              <button
                type="button"
                aria-current={isInUse || undefined}
                onClick={() => {
                  ask('selectAccount', { address });
                  void navigate('/');
                }}
                className="group -ml-3 flex min-w-0 flex-1 cursor-pointer items-center gap-3.5 rounded-sm px-3 py-3 text-left transition-colors duration-[120ms] hover:bg-panel"
              >
                <AccountRing address={address} className="size-10" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium group-hover:text-kiwi">{name}</span>
                  <span className="block text-sm text-moss">
                    <span className="font-mono">{shortAddress(address)}</span>
                    {isInUse && ', in use'}
                  </span>
                </span>
              </button>
              <Link
                to={`/accounts/${String(at + 1)}`}
                aria-label={`About ${name}`}
                title={`About ${name}`}
                className={cn(buttonVariants({ variant: 'quiet', size: 'icon' }), '-mr-2.5')}
              >
                <ChevronRightIcon />
              </Link>
            </li>
          );
        })}
      </ul>
      <Link to="/accounts/add" className={buttonVariants({ variant: 'secondary' })}>
        Add an account
      </Link>
    </Screen>
  );
}

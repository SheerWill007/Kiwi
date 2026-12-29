import { Button, Field, Select } from '@kiwi-wallet/ui';

import type { SiteView } from '../../protocol.ts';
import { useAnswer } from '../answers.ts';
import { Screen } from '../layout.tsx';
import { siteName } from '../sites.tsx';
import { ask, useOpenWallet } from '../wallet.ts';

/** Every website that may see an account, and how to change that. */
export function Sites() {
  const { answer: sites } = useAnswer('getSites', {}, { followsWallet: true });
  return (
    <Screen
      title="Connected websites"
      back="/settings"
      intro="Each of them sees one account. It still has to ask you for every signature and every transaction."
    >
      {sites && sites.length > 0 ? (
        <>
          <ul>
            {sites.map((site) => (
              <Connected key={site.origin} site={site} />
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
              Disconnect all
            </Button>
          )}
        </>
      ) : (
        <p className="text-moss">
          {sites ? 'None. To connect one, look for “Connect” on the website itself.' : '…'}
        </p>
      )}
      <p className="text-sm text-moss">
        Disconnecting does not take back a permission to spend a token. That is a transaction of its
        own.
      </p>
    </Screen>
  );
}

function Connected({ site }: { readonly site: SiteView }) {
  const { accounts } = useOpenWallet();
  const { origin, account, network, connectedAt } = site;
  return (
    <li className="flex flex-col gap-3 border-t border-line py-4 last:border-b">
      <div>
        <p className="font-medium break-all">{siteName(origin)}</p>
        <p className="text-sm text-moss">
          On {network}, since {new Date(connectedAt).toLocaleDateString('en-GB')}
        </p>
      </div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Field label={<span className="text-sm font-normal text-moss">Sees</span>}>
          {(control) => (
            <Select
              value={account}
              onChange={({ target }) => {
                ask('setSiteAccount', { origin, address: target.value });
              }}
              {...control}
              aria-label={`Account for ${siteName(origin)}`}
            >
              {accounts.map(({ address, name }) => (
                <option key={address} value={address} className="bg-panel">
                  {name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Button
          variant="secondary"
          size="small"
          aria-label={`Disconnect ${siteName(origin)}`}
          onClick={() => {
            ask('disconnectSite', { origin });
          }}
        >
          Disconnect
        </Button>
      </div>
    </li>
  );
}

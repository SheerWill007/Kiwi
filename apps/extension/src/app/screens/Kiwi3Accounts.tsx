import { AccountRing, Button, buttonVariants, Checkbox } from '@kiwi-wallet/ui';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';

import { type Kiwi3Account, LIMITS } from '../../protocol.ts';
import { shortAddress } from '../address.tsx';
import { send } from '../client.ts';
import { Form, Submit } from '../Form.tsx';
import { Screen } from '../layout.tsx';
import { request } from '../wallet.ts';

const PAGE = 5;

/**
 * Kiwi 3.0 made a new phrase for every wallet but kept counting, so the account of a phrase can have any
 * number. Without a network connection only the user can tell which address is theirs.
 */
export function Kiwi3Accounts() {
  const navigate = useNavigate();
  const [count, setCount] = useState(PAGE);
  const [listed, setListed] = useState<readonly Kiwi3Account[]>([]);
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set());

  useEffect(() => {
    let isCurrent = true;
    void send('previewKiwi3Accounts', { first: 1, count })
      .then((accounts) => {
        if (isCurrent) setListed(accounts);
      })
      // The wallet was locked in the meantime, and the page already says so.
      .catch(() => undefined);
    return () => {
      isCurrent = false;
    };
  }, [count]);

  const toggle = (number: number) => {
    const next = new Set(chosen);
    if (!next.delete(number)) next.add(number);
    setChosen(next);
  };

  return (
    <Screen
      title="Find your Kiwi 3.0 account"
      back="/accounts/add"
      intro="The old Kiwi numbered its accounts, as in “Ethereum 2”. A phrase usually has just one of them. Choose the address you recognise."
    >
      <Form
        onSubmit={async () => {
          await request('addKiwi3Accounts', { numbers: [...chosen] });
          await navigate('/');
        }}
      >
        <ul aria-label="Kiwi 3.0 accounts">
          {listed.map(({ number, address, isAdded }) => (
            <li key={number} className="border-t border-line py-2 last:border-b">
              <Checkbox
                className="items-center"
                checked={isAdded || chosen.has(number)}
                disabled={isAdded}
                onCheckedChange={() => {
                  toggle(number);
                }}
                label={
                  <span className="flex items-center gap-3">
                    <AccountRing address={address} className="size-8" />
                    <span className="min-w-0">
                      <span className="block font-medium">Ethereum {number}</span>
                      <span className="block font-mono text-sm text-moss" title={address}>
                        {shortAddress(address)}
                        {isAdded && ' (added)'}
                      </span>
                    </span>
                  </span>
                }
              />
            </li>
          ))}
        </ul>
        {count < LIMITS.accounts && (
          <Button
            variant="quiet"
            size="small"
            className="-mt-2 -ml-3 self-start"
            onClick={() => {
              setCount(count + PAGE);
            }}
          >
            Show more numbers
          </Button>
        )}
        <div className="flex flex-wrap gap-3">
          <Submit busy="Adding…">Add to my wallet</Submit>
          <Link to="/" className={buttonVariants({ variant: 'quiet' })}>
            None of these
          </Link>
        </div>
      </Form>
    </Screen>
  );
}

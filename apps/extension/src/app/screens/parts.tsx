import { AccountRing, Exact, SeedRing, shortAddress } from '@kiwi-wallet/ui';
import type { ReactNode } from 'react';

import type { SentItem } from '../../protocol.ts';
import { nameItem } from '../nfts.ts';

/** While Kiwi asks somebody and nobody can do anything else. */
export const Looking = ({ children }: { readonly children: ReactNode }) => (
  <div className="flex items-center gap-4 py-2" role="status">
    <SeedRing isBusy className="size-12" />
    <p className="text-moss">{children}</p>
  </div>
);

/** An item, and how many of it if that is more than one. */
export const nameItems = (item: SentItem) =>
  item.amount === '1' ? nameItem(item) : `${item.amount} × ${nameItem(item)}`;

/** Which item it is. Its name can be made up, and these cannot. */
export const ItemFacts = ({ item: { collection, contract, id } }: { readonly item: SentItem }) => (
  <>
    <Fact title="Collection">
      {collection && `${collection}, `}
      <span title={contract} className="font-mono text-sm">
        {shortAddress(contract)}
      </span>
    </Fact>
    <Fact title="Number">
      <span className="break-all">{id}</span>
    </Fact>
  </>
);

export const Fact = ({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) => (
  <>
    <dt className="text-moss">{title}</dt>
    <dd className="min-w-0 break-words">{children}</dd>
  </>
);

/** Somebody's address, complete, with its ring and the name of the account if it is the user's own. */
export const Person = ({
  title,
  address,
  name,
}: {
  readonly title: string;
  readonly address: string;
  readonly name: string | undefined;
}) => (
  <section aria-label={title} className="flex flex-col gap-2">
    <h2 className="text-moss">{title}</h2>
    <div className="flex items-start gap-4">
      <AccountRing address={address} className="size-12" />
      <div className="min-w-0">
        {name !== undefined && <p className="font-medium">{name}</p>}
        <Exact text={address} perLine={5} />
      </div>
    </div>
  </section>
);

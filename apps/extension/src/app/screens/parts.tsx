import { AccountRing, Exact, SeedRing, shortAddress } from '@kiwi-wallet/ui';
import type { ReactNode } from 'react';

import type { SentCollection, SentItem } from '../../protocol.ts';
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

/** Which collection it is. Its name can be made up, and its address cannot. */
export const CollectionFact = ({ name, contract }: SentCollection) => (
  <Fact title="Collection">
    {name && `${name}, `}
    <span title={contract} className="font-mono text-sm">
      {shortAddress(contract)}
    </span>
  </Fact>
);

/** The same for a single item. */
export const ItemFacts = ({ item: { collection, contract, id } }: { readonly item: SentItem }) => (
  <>
    <CollectionFact name={collection} contract={contract} />
    <Fact title="Number">
      <span className="break-all">{id}</span>
    </Fact>
  </>
);

/** What a permission is for. */
export const nameObject = ({
  symbol,
  item,
  collection,
}: {
  readonly symbol: string;
  readonly item: SentItem | null;
  readonly collection: SentCollection | null;
}): string => (item ? nameItem(item) : collection ? collection.name || 'NFTs' : symbol);

/** Whether this address is the one that belongs to nobody. A permission for a single item ends by giving it to them. */
export const isNobody = (address: string) => /^0x0{40}$/.test(address);

/** A part of a screen under a heading of its own. */
export const Part = ({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) => (
  <section aria-label={title} className="flex flex-col gap-3 border-t border-line pt-5">
    <h2 className="font-medium">{title}</h2>
    {children}
  </section>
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

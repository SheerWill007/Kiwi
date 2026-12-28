import { AccountRing } from '@kiwi-wallet/ui';
import type { ReactNode } from 'react';

import { Exact } from '../address.tsx';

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

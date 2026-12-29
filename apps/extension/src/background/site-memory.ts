import type { AddedNetwork } from '@kiwi-wallet/blockchain-sdk';
import type { Address, Hex } from '@kiwi-wallet/shared-types';
import type { TypedData } from '@kiwi-wallet/wallet-core';

import type { Answer } from '../page/wire.ts';

/** The page of a website, as the browser describes it. Nothing here comes from the page itself. */
export interface SitePage {
  readonly tab: number;
  /** Every document has its own, so that an answer never reaches another website in the same tab. */
  readonly document: string;
  readonly origin: string;
}

/** Something that only the user can decide. */
export type Wish =
  /** To see an account. Two methods ask for that, and each expects another answer. */
  | { readonly kind: 'connect'; readonly answer: 'accounts' | 'permissions' }
  | { readonly kind: 'message'; readonly account: Address; readonly message: Hex }
  | {
      readonly kind: 'typed-data';
      readonly account: Address;
      readonly chainId: number;
      readonly data: TypedData;
    }
  | {
      readonly kind: 'transaction';
      readonly account: Address;
      readonly chainId: number;
      /** As the website sent it. `readCall` reads it, every time. */
      readonly call: unknown;
    }
  | { readonly kind: 'switch-network'; readonly chainId: number }
  | { readonly kind: 'add-network'; readonly network: AddedNetwork };

export interface SiteRequest {
  /** The relay makes these. A page that asks for an account twice waits twice for the same decision. */
  readonly ids: readonly string[];
  readonly page: SitePage;
  readonly wish: Wish;
  /**
   * Whether the window may show it. A page that nobody is looking at has to wait until somebody comes back to it, or
   * until the user asks to see it. Otherwise it could slip its question in between those of another website.
   */
  readonly isInFront: boolean;
  /** The transaction that the user has approved. From then on, the activity knows what became of it. */
  readonly approved?: string;
  /** What was decided, and when. It stays here until the page has got it. */
  readonly decided?: { readonly answer: Answer; readonly at: number };
}

/** A page that has asked something. It hears about changes. */
export interface KnownPage extends SitePage {
  /** The network that it was told. It stays the same while the wallet is locked. */
  readonly chainId: number;
}

/** How the user has treated a website lately. Milliseconds since 1970. */
interface Refusal {
  /** When the user last said no. */
  readonly at: number;
  /** How often they have said no without a longer break. */
  readonly count: number;
  /** Until when Kiwi refuses everything by itself, because the user wants that. */
  readonly ignoredUntil: number;
}

/** What is known about websites while the browser is open. */
export interface SiteMemory {
  /** What websites are waiting for, the oldest first. */
  readonly requests: readonly SiteRequest[];
  /** By the ID of the tab. */
  readonly pages: Readonly<Record<string, KnownPage>>;
  /** By origin. */
  readonly refusals: Readonly<Record<string, Refusal>>;
  /** The ID of the window where the user decides. */
  readonly window: number;
}

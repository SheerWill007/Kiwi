import type { AddedNetwork } from '@kiwi-wallet/blockchain-sdk';
import type { Address, Hex } from '@kiwi-wallet/shared-types';
import type { TypedData } from '@kiwi-wallet/wallet-core';
import type { Channel, Hint, HintKey, Proposal } from '@kiwi-wallet/walletconnect';

import type { Answer } from '../page/wire.ts';

/** The page of a website, as the browser describes it. Nothing here comes from the page itself. */
export interface SitePage {
  readonly tab: number;
  /** Every document has its own, so that an answer never reaches another website in the same tab. */
  readonly document: string;
  readonly origin: string;
}

/** An app that talks through WalletConnect, and one of its questions. */
export interface AppQuestion {
  /** The line on which it has asked. Only this app and Kiwi know its key. */
  readonly topic: string;
  /** The number that the app has given to this question. */
  readonly number: number;
  /** The network that the question is about. */
  readonly chainId: number;
}

export type Asker = SitePage | AppQuestion;

/** Something that only the user can decide. */
export type Wish =
  /** To see an account. Two methods ask for that, and each expects another answer. */
  | { readonly kind: 'connect'; readonly answer: 'accounts' | 'permissions' }
  /** The same through WalletConnect. */
  | { readonly kind: 'link'; readonly proposal: Proposal }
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
      /** As it came. `readCall` reads it, every time. */
      readonly call: unknown;
    }
  | { readonly kind: 'switch-network'; readonly chainId: number }
  | { readonly kind: 'add-network'; readonly network: AddedNetwork };

/** A question that waits for the user, or an answer that waits for whoever has asked. */
export interface SiteRequest {
  /** The first one names the question. A page that asks for an account twice waits twice for the same decision. */
  readonly ids: readonly string[];
  readonly asker: Asker;
  readonly wish: Wish;
  /**
   * Whether the window may show it. A page that nobody is looking at has to wait until somebody comes back to it, or
   * until the user asks to see it. Otherwise it could slip its question in between those of another website.
   */
  readonly isInFront: boolean;
  /** When nobody waits for the answer any more, in milliseconds since 1970. A page waits as long as it is open. */
  readonly expiresAt?: number;
  /** What WalletConnect's server says about the app that asks. */
  readonly hint?: Hint;
  /** The transaction that the user has approved. From then on, the activity knows what became of it. */
  readonly approved?: string;
  /** What was decided, and when. It stays here until whoever has asked has got it. */
  readonly decided?: { readonly answer: Answer; readonly at: number };
}

/** A page that has asked something. It hears about changes. */
export interface KnownPage extends SitePage {
  /** The network that it was told. It stays the same while the wallet is locked. */
  readonly chainId: number;
}

/** How the user has treated a website or an app lately. Milliseconds since 1970. */
interface Refusal {
  /** When the user last said no. */
  readonly at: number;
  /** How often they have said no without a longer break. */
  readonly count: number;
  /** Until when Kiwi refuses everything by itself, because the user wants that. */
  readonly ignoredUntil: number;
}

/** The line that a copied link leads to. An app asks on it once whether it may connect. */
export interface OpenLink extends Channel {
  /** Milliseconds since 1970. */
  readonly expiresAt: number;
}

/** What is known about websites and apps while the browser is open. */
export interface SiteMemory {
  /** What is waiting, the oldest first. */
  readonly requests: readonly SiteRequest[];
  /** By the ID of the tab. */
  readonly pages: Readonly<Record<string, KnownPage>>;
  /** By origin, or by the line of an app. */
  readonly refusals: Readonly<Record<string, Refusal>>;
  /** The ID of the window where the user decides. */
  readonly window: number;
  /** Links that the user has copied from apps. */
  readonly links: readonly OpenLink[];
  /** The latest messages of apps. The relay can deliver the same one twice. */
  readonly heard: readonly string[];
  /** Recognises what WalletConnect's server says about apps, and when Kiwi has asked for it. */
  readonly hintKey: HintKey & { readonly askedAt: number };
}

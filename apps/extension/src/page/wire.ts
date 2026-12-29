// What a web page, the script that Kiwi runs beside it, and the service worker say to each other. All of it is JSON.

/** An error as EIP-1193 describes it. */
export interface Problem {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export type Answer = { readonly result: unknown } | { readonly error: Problem };

/** Something has changed for a website, without it having asked. */
export type SiteEvent =
  | { readonly event: 'accountsChanged'; readonly value: readonly string[] }
  | { readonly event: 'chainChanged'; readonly value: string };

/** From the provider to the relay. The page can send anything, so this is only what a well-behaved one sends. */
export interface PageRequest {
  readonly id: number;
  readonly method: string;
  readonly params: unknown;
}

/** From the relay to the provider. */
export type PageMessage = ({ readonly id: number } & Answer) | SiteEvent;

/** From the relay to the service worker. */
export type SiteMessage = { readonly from: typeof FROM_SITE } & (
  | {
      readonly kind: 'ask';
      /** Made by the relay. It stays the same if the relay has to ask again. */
      readonly id: string;
      readonly method: string;
      readonly params: unknown;
      /** Whether the user is looking at the page, and has clicked or typed something in it. */
      readonly isInUse: boolean;
    }
  /** What became of an earlier request? */
  | { readonly kind: 'remind'; readonly id: string; readonly isInUse: boolean }
  /** The page is gone, so nobody waits for an answer any more. */
  | { readonly kind: 'leave' }
);

/** What the service worker says at once. Somebody may have to decide first. */
export type SiteReply = Answer | { readonly isWaiting: true };

/** From the service worker to the relay, when somebody has decided, or when something may have changed. */
export type SitePush = ({ readonly id: string } & Answer) | SiteEvent;

/** Tells these messages apart from those of Kiwi's own pages. */
export const FROM_SITE = 'site';
/** What the provider says when it hands its end of the line to the relay. */
export const HELLO = 'kiwi-wallet:hello';

/** The codes of EIP-1193, EIP-1474 and EIP-3326. */
export const CODES = {
  rejected: 4001,
  unauthorized: 4100,
  unsupported: 4200,
  disconnected: 4900,
  unknownNetwork: 4902,
  busy: -32002,
  limit: -32005,
  invalidParams: -32602,
  failed: -32603,
} as const;

// What the pages and the service worker say to each other. Pages may import this file, but never
// wallet-core itself: only the service worker opens the vault.

import type {
  Caution,
  Network,
  NetworkErrorCode,
  NotificationChoice,
  RefusalReason,
  Sent,
  ServerReport,
  ServicesErrorCode,
  TokenView,
  TransferErrorCode,
} from '@kiwi-wallet/blockchain-sdk';
import type {
  Kiwi3Account,
  PhraseAnswer,
  WalletErrorCode,
  WalletView,
} from '@kiwi-wallet/wallet-core';

export type {
  Caution,
  Network,
  NotificationChoice,
  RefusalReason,
  SentStatus,
  ServerReport,
  TokenView,
} from '@kiwi-wallet/blockchain-sdk';
export type { AccountView, Kiwi3Account, PhraseAnswer, WalletView } from '@kiwi-wallet/wallet-core';

/** The same numbers as in the packages, for hints on screen. A test compares them. */
export const LIMITS = {
  passwordLength: 12,
  nameLength: 32,
  accounts: 100,
  networkNameLength: 32,
  symbolLength: 11,
  autoLockMinutes: [5, 15, 30, 60],
} as const;

/** The kinds of values a request can carry, and how to recognise them. */
interface Kinds {
  text: string;
  number: number;
  numbers: number[];
  flag: boolean;
  answers: PhraseAnswer[];
}

const isNumber = (value: unknown): value is number => Number.isInteger(value);
const isList = (value: unknown): value is unknown[] => Array.isArray(value) && value.length <= 100;

const CHECKS: { [K in keyof Kinds]: (value: unknown) => value is Kinds[K] } = {
  text: (value) => typeof value === 'string',
  number: isNumber,
  numbers: (value): value is number[] => isList(value) && value.every(isNumber),
  flag: (value) => typeof value === 'boolean',
  answers: (value): value is PhraseAnswer[] =>
    isList(value) &&
    value.every(
      (item) =>
        typeof item === 'object' &&
        item !== null &&
        'position' in item &&
        'word' in item &&
        isNumber(item.position) &&
        typeof item.word === 'string',
    ),
};

/** Every request, with its fields. The types below and the check at run time both come from here. */
const REQUESTS = {
  getState: {},
  touch: {},

  createWallet: { password: 'text' },
  importPhrase: { phrase: 'text', password: 'text' },
  importPrivateKey: { privateKey: 'text', password: 'text' },
  restoreBackup: { backup: 'text', password: 'text' },
  unlock: { password: 'text' },
  lock: {},
  eraseWallet: {},

  addAccount: {},
  addImportedAccount: { privateKey: 'text' },
  previewKiwi3Accounts: { first: 'number', count: 'number' },
  addKiwi3Accounts: { numbers: 'numbers' },
  renameAccount: { address: 'text', name: 'text' },
  selectAccount: { address: 'text' },

  confirmBackup: { answers: 'answers' },
  getBackupFile: {},
  revealPhrase: { password: 'text' },
  revealPrivateKey: { address: 'text', password: 'text' },
  changePassword: { currentPassword: 'text', newPassword: 'text' },
  setAutoLock: { minutes: 'number' },

  selectNetwork: { chainId: 'number' },
  addNetwork: { chainId: 'number', name: 'text', symbol: 'text', server: 'text' },
  removeNetwork: { chainId: 'number' },
  setServer: { chainId: 'number', server: 'text' },
  resetServer: { chainId: 'number' },

  getTokens: {},
  hideToken: { address: 'text', isHidden: 'flag' },
  getActivity: {},

  // These ask servers, so they can take seconds. Other requests do not wait for them.
  getLatestBlock: {},
  identifyServer: { server: 'text' },
  inspectServer: { chainId: 'number', server: 'text' },
  getTransferFee: { chainId: 'number' },
  getBalances: {},
  findKiwi3Money: { first: 'number', count: 'number' },
  lookUpToken: { address: 'text' },
  addToken: { address: 'text' },
  /** An empty `token` stands for the currency of the network. */
  prepareTransfer: { to: 'text', token: 'text', amount: 'text' },
  prepareReplacement: { hash: 'text', kind: 'text' },
  /** Takes back the permission to spend a token. */
  prepareRevoke: { token: 'text', spender: 'text' },
  approve: { id: 'text' },
  followActivity: {},

  // These need the optional server. Without one they only say that there is none.
  connectServices: { server: 'text' },
  connectAccount: {},
  disconnectAccount: {},
  /** Also forgets a server that no longer answers, if the user wants that. */
  disconnectServices: { isForced: 'flag' },
  getPrices: {},
  /** An empty `before` stands for the newest ones. */
  getPayments: { before: 'text' },
  getPortfolio: {},
  getApprovals: {},
  findListedTokens: { text: 'text' },
  getNotifications: {},
  setNotifications: { incoming: 'flag', finished: 'flag', approvals: 'flag' },
  /** Names and settings for the user's other devices, encrypted before they leave this one. */
  startSync: {},
  /** Stops on this device, or on every one and deletes what is on the server. */
  stopSync: { isEverywhere: 'flag' },
  syncNow: {},
} as const satisfies Record<string, Record<string, keyof Kinds>>;

export type RequestName = keyof typeof REQUESTS;

export type Fields<N extends RequestName> = {
  -readonly [F in keyof (typeof REQUESTS)[N]]: (typeof REQUESTS)[N][F] extends keyof Kinds
    ? Kinds[(typeof REQUESTS)[N][F]]
    : never;
};

/** What each request answers with. Everything else answers with nothing. */
interface Answers {
  getState: WalletState;
  /** The words of the new phrase, to write down. */
  createWallet: string[];
  previewKiwi3Accounts: Kiwi3Account[];
  getBackupFile: string;
  revealPhrase: string[];
  revealPrivateKey: string;
  /** Of the network in use. */
  getLatestBlock: number;
  /** The chain ID of the network that the server is on. */
  identifyServer: number;
  inspectServer: ServerReport;
  /** A decimal number in the currency of the network. */
  getTransferFee: string;

  getTokens: TokenView[];
  getActivity: ActivityEntry[];
  getBalances: BalancesView;
  /** What each of these accounts holds on Ethereum, as a decimal number. */
  findKiwi3Money: string[];
  lookUpToken: TokenView & { readonly imitates: string | null };
  prepareTransfer: Review;
  prepareReplacement: Review;
  prepareRevoke: Review;
  /** The hash of the transaction. The activity says what became of it. */
  approve: string;
  /** The latest block of the network in use. */
  followActivity: number;

  getPrices: PricesView;
  getPayments: PaymentsView;
  getPortfolio: PortfolioView;
  getApprovals: ApprovalsView;
  findListedTokens: ListedTokenView[];
  getNotifications: NotificationChoice;
}

/**
 * What one unit is worth in US dollars on the network in use, by the address of the token. An empty address stands for
 * the currency of the network. What is not in here has no price that anybody can vouch for.
 */
export type PricesView = Readonly<Record<string, string>>;

/** A payment that the server has found on the blockchain. */
export interface PaymentView {
  /** `null` if a contract paid, because then the network does not say which transaction it was. */
  readonly hash: string | null;
  readonly block: number;
  /** Milliseconds since 1970. */
  readonly time: number;
  readonly isIncoming: boolean;
  /** Who paid or got it, if the network says so. */
  readonly other: string | null;
  /** The address that `other` looks like. Scammers send small amounts from such addresses. */
  readonly imitates: string | null;
  readonly token: TokenView | null;
  /** The real token that this one seems to imitate. */
  readonly tokenImitates: string | null;
  readonly amount: string;
  readonly symbol: string;
}

export interface PaymentsView {
  readonly payments: readonly PaymentView[];
  /** Asks for older ones. */
  readonly next: string | null;
  /** Since when no payment is missing. `null` if the server does not look after this network. */
  readonly since: number | null;
}

export interface HoldingView {
  readonly chainId: number;
  readonly network: string;
  readonly isTest: boolean;
  readonly token: string | null;
  readonly symbol: string;
  readonly amount: string;
  /** In US dollars, or `null` if the price is not known. */
  readonly usd: string | null;
}

export interface PortfolioView {
  readonly holdings: readonly HoldingView[];
  readonly totalUsd: string;
  /** Whether something is missing in the total. */
  readonly isComplete: boolean;
  /** Chain IDs of networks that did not answer. */
  readonly unreachable: readonly number[];
}

/** Somebody who may spend a token of the account. */
export interface ApprovalView {
  readonly chainId: number;
  readonly network: string;
  readonly token: TokenView;
  readonly spender: string;
  readonly amount: string;
  readonly isUnlimited: boolean;
  readonly approvedAt: number;
}

export interface ApprovalsView {
  readonly approvals: readonly ApprovalView[];
  readonly unreachable: readonly number[];
  readonly since: number;
}

export interface ListedTokenView extends TokenView {
  /** The list that has it, or `null` for Kiwi's own. */
  readonly list: string | null;
  readonly imitates: string | null;
}

/** All amounts are exact decimal numbers. */
export interface BalancesView {
  readonly native: string;
  readonly tokens: readonly {
    readonly token: TokenView;
    /** `null` if the token does not say. */
    readonly balance: string | null;
  }[];
}

/** Something that Kiwi sent. All amounts are exact decimal numbers. */
export type ActivityEntry = Pick<
  Sent,
  'hash' | 'from' | 'nonce' | 'kind' | 'recipient' | 'token' | 'amount' | 'sentAt' | 'status'
> & {
  readonly symbol: string;
  readonly block: number | null;
  readonly fee: string | null;
  /** Why the network refused it. */
  readonly reason: RefusalReason | null;
};

/** What the user has to see before they approve. It describes the transaction that will be signed. */
export interface Review {
  /** Approves this one, once. */
  readonly id: string;
  readonly kind: 'send' | 'speed-up' | 'cancel' | 'revoke';
  readonly chainId: number;
  readonly from: string;
  readonly recipient: string;
  readonly token: TokenView | null;
  readonly amount: string;
  readonly symbol: string;
  /** In the currency of the network: what it will probably cost, and the most it may. */
  readonly fee: string;
  readonly highestFee: string;
  readonly cautions: readonly Caution[];
}

export type Answer<N extends RequestName> = N extends keyof Answers ? Answers[N] : null;

export type WalletState =
  | { readonly status: 'empty' }
  | { readonly status: 'locked' }
  | ({ readonly status: 'unlocked' } & Omit<WalletView, 'settings'> & {
        /** The chain ID of the network in use. */
        readonly network: number;
        readonly networks: readonly Network[];
        /** The optional server, if the user has chosen one. */
        readonly services: ServicesView | null;
      });

export interface ServicesView {
  /** Its name, without anything that could be a key. */
  readonly host: string;
  /** Whether the account in use is connected. */
  readonly isConnected: boolean;
  /** How many accounts are connected. */
  readonly accounts: number;
  /**
   * When this device last exchanged names and settings with the others: milliseconds since 1970, or 0 if it has not
   * worked yet. `null` if the user does not want that.
   */
  readonly syncedAt: number | null;
}

export type ErrorCode =
  | WalletErrorCode
  | NetworkErrorCode
  | ServicesErrorCode
  | TransferErrorCode
  | 'bad-request'
  | 'expired'
  | 'locked'
  | 'no-wallet'
  | 'unexpected'
  | 'wallet-exists';

export type Reply =
  | { readonly ok: true; readonly answer: unknown }
  | { readonly ok: false; readonly code: ErrorCode; readonly message: string };

export type Request = {
  [N in RequestName]: { readonly name: N; readonly fields: Fields<N> };
}[RequestName];

/** Accepts only a known request with exactly its own fields, each of the right kind. */
export function readRequest(message: unknown): Request | undefined {
  if (typeof message !== 'object' || message === null) return undefined;
  const { name, fields, ...rest } = message as Record<string, unknown>;
  if (typeof name !== 'string' || !Object.hasOwn(REQUESTS, name)) return undefined;
  if (typeof fields !== 'object' || fields === null || Object.keys(rest).length > 0) {
    return undefined;
  }

  const expected = Object.entries<keyof Kinds>(REQUESTS[name as RequestName]);
  const given = new Map(Object.entries(fields));
  const isValid =
    given.size === expected.length &&
    expected.every(([field, kind]) => CHECKS[kind](given.get(field)));
  return isValid ? (message as Request) : undefined;
}

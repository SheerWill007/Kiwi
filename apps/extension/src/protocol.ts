// What the pages and the service worker say to each other. Pages may import this file, but never
// wallet-core itself: only the service worker opens the vault.

import type {
  AddedNetwork,
  Caution,
  Network,
  NetworkErrorCode,
  Nft,
  NotificationChoice,
  OwnWords,
  RefusalReason,
  Sent,
  SentCollection,
  SentItem,
  ServerReport,
  ServicesErrorCode,
  TokenView,
  TransferErrorCode,
} from '@kiwi-wallet/blockchain-sdk';
import type {
  Kiwi3Account,
  PhraseAnswer,
  TypedDataField,
  WalletErrorCode,
  WalletView,
} from '@kiwi-wallet/wallet-core';
import type { WalletConnectErrorCode } from '@kiwi-wallet/walletconnect';

export type {
  Caution,
  Network,
  NotificationChoice,
  RefusalReason,
  SentCollection,
  SentItem,
  SentStatus,
  ServerReport,
  TokenView,
} from '@kiwi-wallet/blockchain-sdk';
export type {
  AccountView,
  Kiwi3Account,
  PhraseAnswer,
  TypedDataField,
  WalletView,
} from '@kiwi-wallet/wallet-core';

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

  // NFTs. Whose they are, the blockchain says. What there is at all, only the optional server can find out.
  /** An empty `page` stands for the first one. */
  getNfts: { page: 'text' },
  getNft: { contract: 'text', id: 'text' },
  getNftPicture: { contract: 'text', id: 'text', isLarge: 'flag' },
  /** Looks at a collection. An empty `id` stands for everything there that the user owns, if its contract can list it. */
  findNfts: { contract: 'text', id: 'text' },
  addNfts: { contract: 'text', id: 'text' },
  removeNft: { contract: 'text', id: 'text' },
  /** Shows a collection in the gallery, or keeps it apart. */
  chooseCollection: { contract: 'text', isShown: 'flag' },
  /** `name` is only for the activity. What gets signed is the number. */
  prepareNftTransfer: { contract: 'text', id: 'text', name: 'text', to: 'text', amount: 'text' },
  /** Who may move NFTs of the account without asking, as far as Kiwi can find that out. */
  getNftPermissions: {},
  /** Takes such a permission back. An empty `id` stands for the whole collection. */
  prepareNftRevoke: { contract: 'text', id: 'text', operator: 'text' },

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
  /** What the user's other devices are connected with. Nothing if they exchange nothing. */
  getOtherDevices: {},
  /** Ends a connection of another device. That happens there, as soon as it is unlocked. */
  endElsewhere: { device: 'text', connection: 'text' },

  // Websites. What they want comes from them, but only these requests of Kiwi's own pages can decide about it.
  /** What a website is waiting for, the oldest first. */
  getSiteRequest: {},
  /** Finds out what a transaction or a signature would do. A transaction can only be approved after that. */
  examineSiteRequest: { id: 'text' },
  /**
   * Says yes. `choice` is the account that a website gets to see, or the ID of the transaction that was shown. It is
   * empty for everything else.
   */
  acceptSiteRequest: { id: 'text', choice: 'text' },
  /** Says no. The website can also be ignored for a while. */
  rejectSiteRequest: { id: 'text', isIgnored: 'flag' },
  /** Opens the window where the user decides, or brings it to the front. */
  showSiteRequest: {},
  getSites: {},
  /** Which website is in a tab. Kiwi only knows those that have asked it something. */
  getSiteInTab: { tab: 'number' },
  setSiteAccount: { origin: 'text', address: 'text' },
  disconnectSite: { origin: 'text' },
  disconnectAllSites: {},

  // Apps that are not in this browser. They talk to Kiwi through WalletConnect.
  /** Follows a link that the user has copied from an app. Done when the app has asked, and Kiwi's window shows that. */
  linkApp: { link: 'text' },
  getLinkedApps: {},
  setLinkedAppAccount: { topic: 'text', address: 'text' },
  unlinkApp: { topic: 'text' },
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

  getNfts: NftsView;
  getNft: NftNow;
  /** A JPEG in Base64, or `null` if there is no picture. */
  getNftPicture: string | null;
  findNfts: FoundNfts;
  prepareNftTransfer: Review;
  getNftPermissions: NftPermissionsView;
  prepareNftRevoke: Review;

  getPrices: PricesView;
  getPayments: PaymentsView;
  getPortfolio: PortfolioView;
  getApprovals: ApprovalsView;
  findListedTokens: ListedTokenView[];
  getNotifications: NotificationChoice;
  getOtherDevices: readonly OtherDeviceView[];
  endElsewhere: readonly OtherDeviceView[];

  /** `null` if nobody is waiting. */
  getSiteRequest: SiteRequestView | null;
  examineSiteRequest: SiteReview;
  getSites: SiteView[];
  getSiteInTab: { readonly origin: string; readonly site: SiteView | null } | null;
  getLinkedApps: LinkedAppView[];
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

/** An NFT of the user. The words are from whoever made it, and can say anything. */
export interface NftView extends Nft, OwnWords {
  /** How many of them the user owns, according to the blockchain. */
  readonly amount: string;
  /** Whether others vouch for the collection. If not, there are no web addresses in the words. */
  readonly isKnown: boolean;
  readonly hasPicture: boolean;
  /** Whether it is in the gallery only because the user has added it by hand. */
  readonly isAdded: boolean;
}

/** A collection that is not in the gallery. Most of them are advertising or traps. */
export interface OtherCollection {
  readonly contract: string;
  /** Without web addresses. */
  readonly name: string;
  /** How many of its items are on this page. */
  readonly count: number;
  /** Whether the user has hidden it. Otherwise nobody vouches for it. */
  readonly isHidden: boolean;
}

export interface NftsView {
  /** The gallery. */
  readonly nfts: readonly NftView[];
  readonly others: readonly OtherCollection[];
  /** Asks for more. */
  readonly next: string | null;
  /**
   * Who has found them. `earlier`: the server only knows what was there some time ago. `failed`: it does not answer.
   * `unsupported`: it does not look for NFTs. `off`: this account is not connected to one. What the user has added is
   * there in any case.
   */
  readonly source: 'server' | 'earlier' | 'failed' | 'unsupported' | 'off';
}

/** What the blockchain says about an NFT at this moment. */
export interface NftNow {
  /** How many of them the account in use owns. */
  readonly amount: string;
  /** How many items the collection has, if its contract says so. */
  readonly total: string | null;
  /** What the contract itself says about the item, if it does not only name a web address. */
  readonly words: OwnWords | null;
}

/** Items of the user from one collection. */
/** Somebody who may move NFTs of the account without asking. */
export interface NftPermissionView {
  readonly contract: string;
  /** What the collection calls itself, or nothing. */
  readonly collection: string;
  /** The number of a single item. Empty for everything in the collection, now and later. */
  readonly id: string;
  readonly operator: string;
  /** The marketplace that this contract belongs to, if Kiwi knows it. */
  readonly marketplace: string | null;
  /** Whether thieves have found a way to use that contract. */
  readonly isBroken: boolean;
}

export interface NftPermissionsView {
  /** The most dangerous ones first. */
  readonly permissions: readonly NftPermissionView[];
  /** How many collections Kiwi has asked, and about which marketplaces. */
  readonly collections: number;
  readonly marketplaces: readonly string[];
  /** Who has said which collections there are. */
  readonly source: NftsView['source'];
}

export interface FoundNfts {
  readonly contract: string;
  /** What the collection calls itself, or nothing. */
  readonly collection: string;
  readonly nfts: readonly Pick<NftView, 'id' | 'name' | 'amount'>[];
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
  /** The NFT that was sent, or that nobody may move any longer. */
  readonly item: SentItem | null;
  /** The collection that a permission was for. */
  readonly collection: SentCollection | null;
  readonly block: number | null;
  readonly fee: string | null;
  /** Why the network refused it. */
  readonly reason: RefusalReason | null;
  /** The website that wanted this, as its origin. */
  readonly site: string | null;
  /** Whether only an app itself says that it is this website, because it is not in this browser. */
  readonly isClaimed: boolean;
};

/** What the user has to see before they approve. It describes the transaction that will be signed. */
export interface Review {
  /** Approves this one, once. */
  readonly id: string;
  readonly kind: 'send' | 'speed-up' | 'cancel' | 'revoke';
  /** What the transaction does, whatever the reason for it. */
  readonly does: Sent['kind'];
  readonly chainId: number;
  readonly from: string;
  readonly recipient: string;
  readonly token: TokenView | null;
  readonly amount: string;
  readonly symbol: string;
  /** The NFT that is sent, or that nobody may move any longer. Then the recipient is nobody. */
  readonly item: SentItem | null;
  /** The collection that a permission is for. */
  readonly collection: SentCollection | null;
  /** In the currency of the network: what it will probably cost, and the most it may. */
  readonly fee: string;
  readonly highestFee: string;
  readonly cautions: readonly SiteCaution[];
}

/** An app that may see an account, through WalletConnect. */
export interface LinkedAppView {
  /** Names the connection. */
  readonly topic: string;
  /** What it says about itself. */
  readonly name: string;
  readonly origin: string | null;
  readonly account: string;
  readonly networks: readonly string[];
  /** Milliseconds since 1970. */
  readonly connectedAt: number;
  /** When it is over, unless the user approves something for it until then. */
  readonly expiresAt: number;
  /** Whether the app has heard of the connection. */
  readonly isReached: boolean;
}

/** Another device with the same wallet, and what may see an account there. */
export interface OtherDeviceView {
  readonly device: string;
  /** Such as "Chrome on Windows". */
  readonly name: string;
  /** When it has said this, in milliseconds since 1970. */
  readonly toldAt: number;
  readonly connections: readonly {
    readonly id: string;
    readonly kind: 'site' | 'app';
    /** What an app calls itself. Empty for a website. */
    readonly name: string;
    readonly origin: string | null;
    /** What this device calls the account, or `null` if it does not have it. */
    readonly account: string | null;
    readonly since: number;
    /** Whether the user has ended it, and the other device does not know yet. */
    readonly isEnding: boolean;
  }[];
}

/** A website that may see an account. */
export interface SiteView {
  readonly origin: string;
  readonly account: string;
  readonly chainId: number;
  readonly network: string;
  /** Milliseconds since 1970. */
  readonly connectedAt: number;
}

/** Who is asking for something. */
export type AskerView =
  /** The browser says which website it is. */
  | { readonly kind: 'site'; readonly origin: string }
  /** An app that is not in this browser. It says this about itself, and Kiwi cannot check it. */
  | {
      readonly kind: 'app';
      /** Can be empty. */
      readonly name: string;
      /** The website where it says that it is at home. */
      readonly origin: string | null;
    };

/** What a website or an app is waiting for. */
export interface SiteRequestView {
  readonly id: string;
  readonly asker: AskerView;
  /** How many others are waiting after this one. */
  readonly more: number;
  /** Whether the user has said no to them a moment ago. */
  readonly isInsistent: boolean;
  /** The account that this is about. For a new connection, the one in use. */
  readonly account: string;
  /** The network that this is about. */
  readonly network: { readonly chainId: number; readonly name: string };
  /** What is odd about whoever asks, whatever it is that they want. */
  readonly cautions: readonly SiteCaution[];
  readonly wish: SiteWish;
}

export type SiteWish =
  | { readonly kind: 'connect'; readonly cautions: readonly SiteCaution[] }
  /** An app wants to connect through WalletConnect. */
  | {
      readonly kind: 'link';
      /** The networks that it would use. */
      readonly networks: readonly string[];
      /**
       * Networks that it needs and Kiwi does not have, in WalletConnect's words, such as `eip155:43114`. If there are
       * any, it cannot be connected.
       */
      readonly missing: readonly string[];
      readonly cautions: readonly SiteCaution[];
    }
  | {
      readonly kind: 'message';
      /** `null` if it is no text. */
      readonly text: string | null;
      /** Exactly what gets signed. */
      readonly bytes: string;
      readonly cautions: readonly SiteCaution[];
    }
  | {
      readonly kind: 'typed-data';
      readonly title: string;
      /** Who will use the signature, in their own words. */
      readonly domain: readonly TypedDataField[];
      readonly message: readonly TypedDataField[];
      /** Lets somebody spend a token, or pays somebody. `examineSiteRequest` says more about both. */
      readonly purpose: 'permit' | 'payment' | 'unknown';
      readonly cautions: readonly SiteCaution[];
    }
  /** `examineSiteRequest` says what it would do. */
  | { readonly kind: 'transaction' }
  | {
      readonly kind: 'switch-network';
      readonly to: { readonly chainId: number; readonly name: string; readonly isTest: boolean };
    }
  | { readonly kind: 'add-network'; readonly network: AddedNetwork };

/** What Kiwi has found out about a transaction or a signature. All amounts are exact decimal numbers. */
export interface SiteReview {
  /** Approves this one, once. */
  readonly id: string;
  /** Only for a signature that pays somebody. Whoever has it can carry out the payment. */
  readonly payment: {
    readonly recipient: string;
    /** Between which times that is possible, in milliseconds since 1970. `null` if there is no such limit. */
    readonly after: number | null;
    readonly before: number | null;
    /** Whether nobody else than the recipient can do it. */
    readonly isForRecipient: boolean;
  } | null;
  /** Absent for a signature, because nothing is sent. */
  readonly transaction: {
    readonly kind: Sent['kind'];
    /** Who gets it, or the contract. */
    readonly recipient: string;
    /** In the currency of the network: what it will probably cost, and the most it may. */
    readonly fee: string;
    readonly highestFee: string;
    readonly symbol: string;
    /** What the contract gets to read. */
    readonly data: string;
  } | null;
  /**
   * What the account would have more or less. If no server could try it out, this is only what the transaction itself
   * says, or `null` if that is nothing.
   */
  readonly changes: readonly ChangeView[] | null;
  readonly items: readonly ItemView[];
  /** Who could take something later. */
  readonly grants: readonly GrantView[];
  readonly cautions: readonly SiteCaution[];
}

export interface ChangeView {
  readonly isIncoming: boolean;
  /** `null` if the token does not say how it counts. */
  readonly amount: string | null;
  readonly symbol: string;
  /** `null` for the currency of the network, and for a token that does not say what it is. */
  readonly token: TokenView | null;
  /** The contract of the token. */
  readonly address: string | null;
}

export interface ItemView {
  readonly isIncoming: boolean;
  /** The contract of the collection. */
  readonly collection: string;
  /** What the collection calls itself, or nothing. */
  readonly name: string;
  readonly id: string;
  /** How many of them. */
  readonly amount: string;
}

export interface GrantView {
  readonly spender: string;
  /** The contract of the token or the collection. */
  readonly address: string;
  readonly token: TokenView | null;
  /** What a collection calls itself. Empty for a token, and for a collection without a name. */
  readonly collection: string;
  /** How much, or which item. `null` if it is everything, now and later. */
  readonly limit: { readonly amount: string } | { readonly item: string } | null;
}

/** Something the user should know before they say yes. The dangerous ones need an extra confirmation. */
export type SiteCaution =
  | Caution
  /** The name of the website has letters that can look like others. */
  | { readonly kind: 'foreign-letters'; readonly isDangerous: false }
  /** The data is no text, so nobody can say what it means. */
  | { readonly kind: 'unreadable'; readonly isDangerous: true }
  /** The text has characters that nobody would see. */
  | { readonly kind: 'hidden-characters'; readonly isDangerous: false }
  /** It signs the user in to another website. */
  | { readonly kind: 'other-site'; readonly isDangerous: true; readonly of: string }
  /** It signs the user in to a website, and nobody can say whether the app belongs to it. */
  | { readonly kind: 'unproven-site'; readonly isDangerous: true; readonly of: string }
  /** WalletConnect's server has seen the app at another website than the one it names. */
  | { readonly kind: 'seen-elsewhere'; readonly isDangerous: true; readonly of: string }
  /** Others have reported the app to WalletConnect. */
  | { readonly kind: 'reported'; readonly isDangerous: true }
  | { readonly kind: 'other-account'; readonly isDangerous: true }
  /** The signature is good on every network. */
  | { readonly kind: 'every-network'; readonly isDangerous: false }
  /** Typed data that Kiwi can read but not explain. */
  | { readonly kind: 'unknown-purpose'; readonly isDangerous: false }
  /** Nobody could try it out, so Kiwi does not know what it would do. */
  | { readonly kind: 'untried'; readonly isDangerous: true }
  /** Kiwi has tried it out and sees no change, but cannot read either what it is for. */
  | { readonly kind: 'no-change'; readonly isDangerous: false }
  /** Somebody could take all of a token, now and later. `null` if the token does not say what it is called. */
  | { readonly kind: 'unlimited'; readonly isDangerous: true; readonly symbol: string | null }
  /** Somebody could take everything in a collection, now and later. */
  | { readonly kind: 'whole-collection'; readonly isDangerous: true }
  /** An NFT arrives, and nobody can say whether it is the real one. */
  | { readonly kind: 'unknown-collection'; readonly isDangerous: false }
  /** Whoever gets a permission is no app, but somebody with a key. */
  | { readonly kind: 'person'; readonly isDangerous: true };

export type Answer<N extends RequestName> = N extends keyof Answers ? Answers[N] : null;

export type WalletState = {
  /** Who has been waiting longest for a decision. */
  readonly waiting: AskerView | null;
  /** Whether this copy of Kiwi can connect apps through WalletConnect. */
  readonly canLink: boolean;
} & (
  | { readonly status: 'empty' }
  | { readonly status: 'locked' }
  | ({ readonly status: 'unlocked' } & Omit<WalletView, 'settings'> & {
        /** The chain ID of the network in use. */
        readonly network: number;
        readonly networks: readonly Network[];
        /** The optional server, if the user has chosen one. */
        readonly services: ServicesView | null;
      })
);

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
  | WalletConnectErrorCode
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

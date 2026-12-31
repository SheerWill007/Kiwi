import type { Address, Hex, Transaction } from '@kiwi-wallet/shared-types';

import { type Bytes, toHex, wipe } from '../bytes.ts';
import { accountPath, kiwi3Path } from '../derivation.ts';
import { WalletError } from '../errors.ts';
import { RecoveryPhrase } from '../recovery-phrase.ts';
import { parsePrivateKey, type SignedTransaction, Signer } from '../signer.ts';
import type { TypedData } from '../typed-data.ts';
import { changePassword, createVault, readVault, unlockVault, writeVault } from '../vault/vault.ts';
import {
  type AccountOrigin,
  type AutoLockMinutes,
  type Contents,
  decodeContents,
  encodeContents,
  fromText,
  isAutoLock,
  type Settings,
  type StoredAccount,
  toText,
} from './contents.ts';
import { checkName, freeName, nameLike } from './names.ts';
import { openSync, sealSync, type SyncPlace, syncSigner } from './sync.ts';

/** An unlocked wallet. The functions here take one and return a new one. They keep nothing themselves. */
export interface OpenWallet {
  /** Encrypted text. The same text is stored on the device and saved as a backup file. */
  readonly vault: string;
  /** Opens the vault without the password. Keep it in memory only, and forget it to lock the wallet. */
  readonly sessionKey: string;
}

export interface AccountView {
  readonly address: Address;
  readonly name: string;
  readonly kind: AccountOrigin['kind'];
  /** Which one of its kind it is. With the same phrase, it is the same account on every device. */
  readonly number: number | null;
}

/** What screens may show. There are no secrets in it. */
export interface WalletView {
  readonly accounts: readonly AccountView[];
  readonly selected: Address;
  readonly hasPhrase: boolean;
  readonly backedUp: boolean;
  readonly autoLockMinutes: AutoLockMinutes;
  readonly settings: Settings;
}

export interface Kiwi3Account {
  readonly number: number;
  readonly address: Address;
  readonly isAdded: boolean;
}

/** One word of the recovery phrase. Positions start at 1, as on screen. */
export interface PhraseAnswer {
  readonly position: number;
  readonly word: string;
}

const DEFAULT_AUTO_LOCK = 15;
export const MAX_ACCOUNTS = 100;
/** How many words of the phrase prove that it was written down. */
const MIN_ANSWERS = 3;

// ---- Starting a wallet

/** Makes a wallet with a new recovery phrase. This returns the words once, to be written down. */
export async function createWallet(
  password: string,
): Promise<{ readonly wallet: OpenWallet; readonly words: string[] }> {
  const phrase = RecoveryPhrase.create();
  try {
    const wallet = await seal(password, { ...firstContents(phrase), backedUp: false });
    return { wallet, words: phrase.words() };
  } finally {
    phrase.wipe();
  }
}

export async function importPhrase(password: string, text: string): Promise<OpenWallet> {
  const phrase = RecoveryPhrase.parse(text);
  try {
    return await seal(password, { ...firstContents(phrase), backedUp: true });
  } finally {
    phrase.wipe();
  }
}

/** Makes a wallet that holds a single private key and has no recovery phrase. */
export async function importPrivateKey(password: string, text: string): Promise<OpenWallet> {
  const account = importedAccount(text, []);
  return seal(password, {
    entropy: null,
    backedUp: false,
    autoLockMinutes: DEFAULT_AUTO_LOCK,
    selected: account.address,
    accounts: [account],
    settings: {},
  });
}

/** Opens a stored vault or a backup file. The password is the one it was made with. */
export async function unlockWallet(vault: string, password: string): Promise<OpenWallet> {
  const dataKey = await unlockVault(vault, password);
  const wallet = { vault, sessionKey: toText(dataKey) };
  wipe(dataKey);
  requireMatchingKeys(await open(wallet));
  return wallet;
}

/** Makes a new vault with the same contents. The old password and session key do not open it. */
export async function changeWalletPassword(
  vault: string,
  currentPassword: string,
  newPassword: string,
): Promise<OpenWallet> {
  const { vault: next, dataKey } = await changePassword(vault, currentPassword, newPassword);
  const sessionKey = toText(dataKey);
  wipe(dataKey);
  return { vault: next, sessionKey };
}

// ---- Accounts and settings

export async function viewWallet(wallet: OpenWallet): Promise<WalletView> {
  const { accounts, entropy, ...rest } = await open(wallet);
  return {
    ...rest,
    hasPhrase: entropy !== null,
    accounts: accounts.map((account) => {
      const { address, name, kind } = account;
      return { address, name, kind, number: numberOf(account) };
    }),
  };
}

/** Adds the next account of the recovery phrase and selects it. */
export function addAccount(wallet: OpenWallet): Promise<OpenWallet> {
  return change(wallet, (contents) => {
    const used = contents.accounts.flatMap((a) => (a.kind === 'phrase' ? [a.index] : []));
    const index = Math.max(-1, ...used) + 1;
    return withAccounts(contents, [phraseAccount(contents, { kind: 'phrase', index })]);
  });
}

export function addImportedAccount(wallet: OpenWallet, privateKey: string): Promise<OpenWallet> {
  return change(wallet, (contents) =>
    withAccounts(contents, [importedAccount(privateKey, contents.accounts)]),
  );
}

/** Lists accounts at the numbers Kiwi 3.0 may have used, for the user to recognise theirs. */
export async function previewKiwi3Accounts(
  wallet: OpenWallet,
  first: number,
  count: number,
): Promise<Kiwi3Account[]> {
  const contents = await open(wallet);
  const numbers = Array.from({ length: Math.min(count, MAX_ACCOUNTS) }, (_, at) => first + at);
  return withPhrase(contents, (phrase) =>
    numbers.map((number) => {
      const address = addressAt(phrase, { kind: 'kiwi3', number });
      return { number, address, isAdded: contents.accounts.some((a) => a.address === address) };
    }),
  );
}

export function addKiwi3Accounts(
  wallet: OpenWallet,
  numbers: readonly number[],
): Promise<OpenWallet> {
  return change(wallet, (contents) =>
    withAccounts(
      contents,
      numbers.map((number) => phraseAccount(contents, { kind: 'kiwi3', number })),
    ),
  );
}

export function renameAccount(
  wallet: OpenWallet,
  address: string,
  name: string,
): Promise<OpenWallet> {
  return change(wallet, (contents) => {
    const account = find(contents, address);
    const others = contents.accounts.filter((other) => other !== account);
    const checked = checkName(name, others);
    return {
      ...contents,
      accounts: contents.accounts.map((a) => (a === account ? { ...a, name: checked } : a)),
    };
  });
}

/**
 * Takes over names that the user gave on another device. If a name is taken here, the account gets one that is close
 * to it. Accounts that are not mentioned give way.
 */
export function takeOverNames(
  wallet: OpenWallet,
  names: Readonly<Record<string, string>>,
): Promise<OpenWallet> {
  return change(wallet, (contents) => {
    const isMentioned = ({ address }: StoredAccount) => names[address] !== undefined;
    const others = contents.accounts.filter((account) => !isMentioned(account));
    const renamed: StoredAccount[] = [];
    for (const account of [...contents.accounts.filter(isMentioned), ...others]) {
      const wanted = names[account.address] ?? account.name;
      renamed.push({ ...account, name: nameLike(wanted, account.name, renamed) });
    }
    const inOrder = contents.accounts.map((account) =>
      find({ accounts: renamed }, account.address),
    );
    return { ...contents, accounts: inOrder };
  });
}

export function selectAccount(wallet: OpenWallet, address: string): Promise<OpenWallet> {
  return change(wallet, (contents) => ({ ...contents, selected: find(contents, address).address }));
}

export function setAutoLock(wallet: OpenWallet, minutes: number): Promise<OpenWallet> {
  return change(wallet, (contents) => {
    if (!isAutoLock(minutes)) throw new RangeError('This is not one of the choices.');
    return { ...contents, autoLockMinutes: minutes };
  });
}

/** Stores what the rest of Kiwi keeps with the accounts: encrypted, and part of every backup. */
export function saveSettings(wallet: OpenWallet, settings: Settings): Promise<OpenWallet> {
  return change(wallet, (contents) => ({ ...contents, settings }));
}

/** Marks the phrase as written down, if at least three words at different positions are right. */
export function confirmBackup(
  wallet: OpenWallet,
  answers: readonly PhraseAnswer[],
): Promise<OpenWallet> {
  return change(wallet, (contents) => {
    const words = withPhrase(contents, (phrase) => phrase.words());
    const wrong = answers.find(
      ({ position, word }) => words[position - 1] !== word.trim().toLowerCase(),
    );
    if (wrong) {
      const position = String(wrong.position);
      throw new WalletError('phrase-mismatch', `Word ${position} is not right.`);
    }
    if (new Set(answers.map(({ position }) => position)).size < MIN_ANSWERS) {
      throw new WalletError('phrase-mismatch', 'Some words are missing.');
    }
    return { ...contents, backedUp: true };
  });
}

// ---- Showing secrets. These take the password, never the session key.

export async function revealPhrase(vault: string, password: string): Promise<string[]> {
  const contents = await open(await unlockWallet(vault, password));
  return withPhrase(contents, (phrase) => phrase.words());
}

export async function revealPrivateKey(
  vault: string,
  password: string,
  address: string,
): Promise<Hex> {
  const contents = await open(await unlockWallet(vault, password));
  const key = keyOf(contents, find(contents, address));
  try {
    return toHex(key);
  } finally {
    wipe(key);
  }
}

// ---- Signing

export function signTransaction(
  wallet: OpenWallet,
  transaction: Transaction,
  chainId: number,
): Promise<SignedTransaction> {
  return signAs(wallet, transaction.from, (signer) => signer.signTransaction(transaction, chainId));
}

export function signMessage(
  wallet: OpenWallet,
  address: string,
  message: Uint8Array,
): Promise<Hex> {
  return signAs(wallet, address, (signer) => signer.signMessage(message));
}

export function signTypedData(
  wallet: OpenWallet,
  address: string,
  data: TypedData,
  chainId: number,
): Promise<Hex> {
  return signAs(wallet, address, (signer) => signer.signTypedData(data, chainId));
}

async function signAs<T>(
  wallet: OpenWallet,
  address: string,
  sign: (signer: Signer) => T,
): Promise<T> {
  const contents = await open(wallet);
  const signer = signerFor(contents, find(contents, address));
  try {
    return sign(signer);
  } finally {
    signer.wipe();
  }
}

// ---- Exchanging names and settings with the other devices of the user

/** The address that stands for the whole wallet. It is no account, and nobody can tell which ones belong to it. */
export function syncAddress(wallet: OpenWallet): Promise<Address> {
  return withEntropy(wallet, async (entropy) => {
    const signer = await syncSigner(entropy);
    signer.wipe();
    return signer.address;
  });
}

/** Signs a message as this address. */
export function signForSync(wallet: OpenWallet, message: Uint8Array): Promise<Hex> {
  return withEntropy(wallet, async (entropy) => {
    const signer = await syncSigner(entropy);
    try {
      return signer.signMessage(message);
    } finally {
      signer.wipe();
    }
  });
}

/** Encrypts a text that only a wallet with the same recovery phrase can read. */
export function sealForSync(wallet: OpenWallet, text: string, place: SyncPlace): Promise<string> {
  return withEntropy(wallet, (entropy) => sealSync(entropy, text, place));
}

export function openFromSync(
  wallet: OpenWallet,
  sealed: string,
  place: SyncPlace,
): Promise<string> {
  return withEntropy(wallet, (entropy) => openSync(entropy, sealed, place));
}

async function withEntropy<T>(wallet: OpenWallet, use: (entropy: Bytes) => Promise<T>): Promise<T> {
  const { entropy } = await open(wallet);
  if (entropy === null) throw noPhrase();
  const bytes = fromText(entropy);
  try {
    return await use(bytes);
  } finally {
    wipe(bytes);
  }
}

// ---- Helpers

async function seal(password: string, contents: Contents): Promise<OpenWallet> {
  const bytes = encodeContents(contents);
  try {
    const { vault, dataKey } = await createVault(password, bytes);
    const sessionKey = toText(dataKey);
    wipe(dataKey);
    return { vault, sessionKey };
  } finally {
    wipe(bytes);
  }
}

async function open({ vault, sessionKey }: OpenWallet): Promise<Contents> {
  const dataKey = fromText(sessionKey);
  const bytes = await readVault(vault, dataKey);
  try {
    return decodeContents(bytes);
  } finally {
    wipe(dataKey, bytes);
  }
}

async function change(
  wallet: OpenWallet,
  edit: (contents: Contents) => Contents,
): Promise<OpenWallet> {
  const bytes = encodeContents(edit(await open(wallet)));
  const dataKey = fromText(wallet.sessionKey);
  try {
    return { ...wallet, vault: await writeVault(wallet.vault, dataKey, bytes) };
  } finally {
    wipe(dataKey, bytes);
  }
}

function firstContents(phrase: RecoveryPhrase): Omit<Contents, 'backedUp'> {
  const entropy = phrase.entropy();
  const address = addressAt(phrase, { kind: 'phrase', index: 0 });
  try {
    return {
      entropy: toText(entropy),
      autoLockMinutes: DEFAULT_AUTO_LOCK,
      selected: address,
      accounts: [{ kind: 'phrase', index: 0, address, name: 'Account 1' }],
      settings: {},
    };
  } finally {
    wipe(entropy);
  }
}

type PhraseOrigin = Exclude<AccountOrigin, { kind: 'imported' }>;

const pathOf = (origin: PhraseOrigin) =>
  origin.kind === 'phrase' ? accountPath(origin.index) : kiwi3Path(origin.number);

function addressAt(phrase: RecoveryPhrase, origin: PhraseOrigin): Address {
  const signer = phrase.signer(pathOf(origin));
  signer.wipe();
  return signer.address;
}

function phraseAccount(contents: Contents, origin: PhraseOrigin): StoredAccount {
  const address = withPhrase(contents, (phrase) => addressAt(phrase, origin));
  const name =
    origin.kind === 'phrase'
      ? freeName('Account', contents.accounts, origin.index + 1)
      : freeName('Kiwi 3.0 account', contents.accounts, origin.number);
  return { ...origin, address, name };
}

function importedAccount(text: string, others: readonly StoredAccount[]): StoredAccount {
  const key = parsePrivateKey(text);
  const signer = new Signer(key);
  signer.wipe();
  try {
    const name = freeName('Imported account', others, 1);
    return { kind: 'imported', privateKey: toText(key), address: signer.address, name };
  } finally {
    wipe(key);
  }
}

/** Adds accounts and selects the first of them. */
function withAccounts(contents: Contents, added: readonly StoredAccount[]): Contents {
  const accounts = [...contents.accounts, ...added];
  const [first] = added;
  if (!first) throw new WalletError('account-missing', 'Choose at least one account.');
  if (new Set(accounts.map(({ address }) => address)).size < accounts.length) {
    throw new WalletError('account-exists', 'This account is already in your wallet.');
  }
  if (accounts.length > MAX_ACCOUNTS) {
    throw new WalletError('account-limit', `A wallet can hold ${String(MAX_ACCOUNTS)} accounts.`);
  }
  return { ...contents, accounts, selected: first.address };
}

function numberOf(account: StoredAccount): number | null {
  if (account.kind === 'imported') return null;
  return account.kind === 'phrase' ? account.index : account.number;
}

function find({ accounts }: Pick<Contents, 'accounts'>, address: string): StoredAccount {
  const account = accounts.find((a) => a.address.toLowerCase() === address.toLowerCase());
  if (!account) throw new WalletError('account-missing', 'This account is not in your wallet.');
  return account;
}

const noPhrase = () => new WalletError('phrase-missing', 'This wallet has no recovery phrase.');

function withPhrase<T>({ entropy }: Contents, use: (phrase: RecoveryPhrase) => T): T {
  if (entropy === null) throw noPhrase();
  const bytes = fromText(entropy);
  const phrase = RecoveryPhrase.fromEntropy(bytes);
  try {
    return use(phrase);
  } finally {
    phrase.wipe();
    wipe(bytes);
  }
}

function keyOf(contents: Contents, account: StoredAccount) {
  return account.kind === 'imported'
    ? fromText(account.privateKey)
    : withPhrase(contents, (phrase) => phrase.privateKey(pathOf(account)));
}

function signerFor(contents: Contents, account: StoredAccount): Signer {
  const key = keyOf(contents, account);
  try {
    return new Signer(key);
  } finally {
    wipe(key);
  }
}

/** Money sent to an address that no stored key belongs to would be lost, so this checks every one. */
function requireMatchingKeys(contents: Contents): void {
  for (const account of contents.accounts) {
    const signer = signerFor(contents, account);
    signer.wipe();
    if (signer.address !== account.address) {
      throw new WalletError('vault-damaged', 'This vault is damaged or was changed.');
    }
  }
}

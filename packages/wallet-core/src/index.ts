export { WalletError, type WalletErrorCode } from './errors.ts';
export type { SignedTransaction } from './signer.ts';
export {
  type ReadableTypedData,
  readTypedData,
  type TypedData,
  type TypedDataField,
} from './typed-data.ts';
export { MIN_PASSWORD_LENGTH } from './vault/vault.ts';
export { AUTO_LOCK_MINUTES, type AutoLockMinutes, type Settings } from './wallet/contents.ts';
export { MAX_NAME_LENGTH } from './wallet/names.ts';
export type { SyncPlace } from './wallet/sync.ts';
export {
  type AccountView,
  addAccount,
  addImportedAccount,
  addKiwi3Accounts,
  changeWalletPassword,
  confirmBackup,
  createWallet,
  importPhrase,
  importPrivateKey,
  type Kiwi3Account,
  MAX_ACCOUNTS,
  openFromSync,
  type OpenWallet,
  type PhraseAnswer,
  previewKiwi3Accounts,
  renameAccount,
  revealPhrase,
  revealPrivateKey,
  saveSettings,
  sealForSync,
  selectAccount,
  setAutoLock,
  signForSync,
  signMessage,
  signTransaction,
  signTypedData,
  syncAddress,
  takeOverNames,
  unlockWallet,
  viewWallet,
  type WalletView,
} from './wallet/wallet.ts';

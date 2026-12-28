export { WalletError, type WalletErrorCode } from './errors.ts';
export { RecoveryPhrase } from './recovery-phrase.ts';
export { parsePrivateKey, type SignedTransaction, Signer } from './signer.ts';
export type { TypedData } from './typed-data.ts';
export {
  changePassword,
  createVault,
  MIN_PASSWORD_LENGTH,
  type OpenVault,
  readVault,
  unlockVault,
  writeVault,
} from './vault/vault.ts';

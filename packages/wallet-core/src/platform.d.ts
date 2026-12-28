// The only globals wallet-core takes from the platform, and only the parts it uses. The lint list
// WALLET_CORE_GLOBALS names the same ones, and a test compares the two.

interface AesGcmKey {
  readonly type: string;
}

/** Only good for deriving keys, so it cannot be mistaken for one that encrypts. */
interface HkdfSecret {
  readonly algorithm: { readonly name: string };
}

interface HkdfSettings {
  readonly name: 'HKDF';
  readonly hash: 'SHA-256';
  readonly salt: Uint8Array<ArrayBuffer>;
  readonly info: Uint8Array<ArrayBuffer>;
}

interface AesGcmSettings {
  readonly name: 'AES-GCM';
  readonly iv: Uint8Array<ArrayBuffer>;
  readonly additionalData: Uint8Array<ArrayBuffer>;
  readonly tagLength: 128;
}

declare const crypto: {
  getRandomValues(array: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer>;
  readonly subtle: {
    importKey(
      format: 'raw',
      key: Uint8Array<ArrayBuffer>,
      algorithm: 'AES-GCM',
      extractable: false,
      usages: ('encrypt' | 'decrypt')[],
    ): Promise<AesGcmKey>;
    importKey(
      format: 'raw',
      secret: Uint8Array<ArrayBuffer>,
      algorithm: 'HKDF',
      extractable: false,
      usages: ['deriveBits'],
    ): Promise<HkdfSecret>;
    deriveBits(settings: HkdfSettings, secret: HkdfSecret, bits: number): Promise<ArrayBuffer>;
    encrypt(
      settings: AesGcmSettings,
      key: AesGcmKey,
      data: Uint8Array<ArrayBuffer>,
    ): Promise<ArrayBuffer>;
    decrypt(
      settings: AesGcmSettings,
      key: AesGcmKey,
      data: Uint8Array<ArrayBuffer>,
    ): Promise<ArrayBuffer>;
  };
};

declare class TextEncoder {
  encode(text: string): Uint8Array<ArrayBuffer>;
}

declare class TextDecoder {
  decode(bytes: Uint8Array<ArrayBuffer>): string;
}

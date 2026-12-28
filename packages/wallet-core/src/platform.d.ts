// The only globals wallet-core takes from the platform, and only the parts it uses. The lint list
// WALLET_CORE_GLOBALS names the same ones, and a test compares the two.

interface AesGcmKey {
  readonly type: string;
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

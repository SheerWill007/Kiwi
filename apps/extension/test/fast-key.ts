/**
 * Stands in for Argon2id, which is slow on purpose. This is no password hashing and protects nothing, so it must
 * stay in the tests. wallet-core tests the real one, and so does the test in real Chrome.
 */
export const fastKey = (password: string, { salt }: { readonly salt: Uint8Array }) =>
  Uint8Array.from({ length: 32 }, (_, at) => password.charCodeAt(at) ^ (salt[at] ?? 0));

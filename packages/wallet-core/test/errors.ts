import { WalletError } from '../src/errors.ts';

const NONE = 'no error';

/** The code of the WalletError that `action` throws. Any other error fails the test. */
export function errorCode(action: () => unknown): string {
  try {
    action();
    return NONE;
  } catch (error) {
    return codeOf(error);
  }
}

export async function rejectionCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return NONE;
  } catch (error) {
    return codeOf(error);
  }
}

function codeOf(error: unknown): string {
  if (error instanceof WalletError) return error.code;
  throw error;
}

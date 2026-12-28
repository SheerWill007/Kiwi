import { NetworkError } from './errors.ts';

/** The content security policy of the extension allows http for the same two names. */
const THIS_COMPUTER = new Set(['localhost', '127.0.0.1']);
const MAX_LENGTH = 500;

const invalid = (message: string) => new NetworkError('server-address', message);

/**
 * Checks the address of a server and returns it in its usual form. Without HTTPS, anybody on the way could
 * change what the server says. Only a node on this computer needs none.
 */
export function checkServerAddress(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw invalid('Type the full address. It starts with https://');
  }
  const isLocal = url.protocol === 'http:' && THIS_COMPUTER.has(url.hostname);
  if (url.protocol !== 'https:' && !isLocal) {
    throw invalid(
      'Use an address that starts with https://. Only http://localhost needs no https.',
    );
  }
  if (url.username || url.password) {
    throw invalid('Kiwi cannot use an address with a user name or password in it.');
  }
  if (url.hash || url.href.length > MAX_LENGTH) throw invalid('This address cannot be right.');
  return url.href;
}

import { NetworkError } from '@kiwi-wallet/blockchain-sdk';
import { WalletError } from '@kiwi-wallet/wallet-core';

import { readRequest, type Reply, type Request } from '../protocol.ts';
import { Later, ServiceError, type WalletService } from './service.ts';

type Sender = Pick<chrome.runtime.MessageSender, 'id' | 'origin'>;

/**
 * Answers messages from Kiwi's own pages and ignores everyone else. The browser fills in who the sender is,
 * so a web page cannot pretend. Requests wait for each other: two windows that change the wallet at the same
 * time would otherwise undo each other's changes. Only the part that waits for a server holds up nobody.
 */
export function createListener(
  service: WalletService,
  own: Required<Sender>,
): (message: unknown, sender: Sender, answer: (reply: Reply) => void) => boolean {
  let last: Promise<unknown> = Promise.resolve();

  return (message, sender, answer) => {
    if (sender.id !== own.id || sender.origin !== own.origin) return false;

    const request = readRequest(message);
    if (!request) {
      answer(failure('bad-request', 'Kiwi did not understand this request.'));
      return false;
    }
    const handler = service[request.name] as (fields: Request['fields']) => Promise<unknown>;
    const first = last.then(() => attempt(() => handler(request.fields)));
    last = first;
    void first
      .then((reply) =>
        reply.ok && reply.answer instanceof Later ? attempt(reply.answer.run) : reply,
      )
      .then(answer);
    // Keeps the channel open until the answer is ready.
    return true;
  };
}

async function attempt(action: () => Promise<unknown>): Promise<Reply> {
  try {
    return { ok: true, answer: await action() };
  } catch (error) {
    if ([WalletError, NetworkError, ServiceError].some((kind) => error instanceof kind)) {
      const { code, message } = error as WalletError | NetworkError | ServiceError;
      return failure(code, message);
    }
    // Not shown and not logged, because it could contain anything.
    return failure('unexpected', 'Something went wrong. Please try again.');
  }
}

const failure = (code: Extract<Reply, { ok: false }>['code'], message: string): Reply => ({
  ok: false,
  code,
  message,
});

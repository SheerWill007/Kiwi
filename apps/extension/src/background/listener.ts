import { WalletError } from '@kiwi-wallet/wallet-core';

import { readRequest, type Reply, type Request } from '../protocol.ts';
import { ServiceError, type WalletService } from './service.ts';

type Sender = Pick<chrome.runtime.MessageSender, 'id' | 'origin'>;

/**
 * Answers messages from Kiwi's own pages and ignores everyone else. The browser fills in who the sender is,
 * so a web page cannot pretend. Requests wait for each other: two windows that change the wallet at the same
 * time would otherwise undo each other's changes.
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
    const reply = last.then(() => carryOut(service, request));
    last = reply;
    void reply.then(answer);
    // Keeps the channel open until the answer is ready.
    return true;
  };
}

async function carryOut(service: WalletService, { name, fields }: Request): Promise<Reply> {
  try {
    const handler = service[name] as (fields: Request['fields']) => Promise<unknown>;
    return { ok: true, answer: await handler(fields) };
  } catch (error) {
    if (error instanceof WalletError || error instanceof ServiceError) {
      return failure(error.code, error.message);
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

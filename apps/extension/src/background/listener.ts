import { NetworkError, ServicesError, TransferError } from '@kiwi-wallet/blockchain-sdk';
import { WalletError } from '@kiwi-wallet/wallet-core';

import { readRequest, type Reply, type Request } from '../protocol.ts';
import { type InTurn, Later, ServiceError } from './requests.ts';
import type { WalletService } from './service.ts';

type Sender = Pick<chrome.runtime.MessageSender, 'id' | 'origin'>;

/**
 * Answers messages from Kiwi's own pages and ignores everyone else. The browser fills in who the sender is,
 * so a web page cannot pretend. Requests wait for each other: two windows that change the wallet at the same
 * time would otherwise undo each other's changes. Only the part that waits for a server holds up nobody. If
 * something has to be stored afterwards, that waits for its turn again.
 */
export function createListener(
  service: WalletService,
  own: Required<Sender>,
): (message: unknown, sender: Sender, answer: (reply: Reply) => void) => boolean {
  let last: Promise<unknown> = Promise.resolve();
  const inTurn: InTurn = (action) => {
    const result = last.then(action);
    last = result.catch(() => undefined);
    return result;
  };

  return (message, sender, answer) => {
    if (sender.id !== own.id || sender.origin !== own.origin) return false;

    const request = readRequest(message);
    if (!request) {
      answer(failure('bad-request', 'Kiwi did not understand this request.'));
      return false;
    }
    const handler = service[request.name] as (fields: Request['fields']) => Promise<unknown>;
    void attempt(async () => {
      const first = await inTurn(() => handler(request.fields));
      return first instanceof Later ? (first as Later<unknown>).run(inTurn) : first;
    }).then((reply) => {
      answer(reply);
      if (reply.ok) service.afterwards(request.name, inTurn).catch(() => undefined);
    });
    // Keeps the channel open until the answer is ready.
    return true;
  };
}

/** Their messages are written for the user. */
const KNOWN = [WalletError, NetworkError, ServicesError, TransferError, ServiceError] as const;

async function attempt(action: () => Promise<unknown>): Promise<Reply> {
  try {
    return { ok: true, answer: await action() };
  } catch (error) {
    if (KNOWN.some((kind) => error instanceof kind)) {
      const { code, message } = error as InstanceType<(typeof KNOWN)[number]>;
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

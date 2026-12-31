import { NetworkError, Reverted, TransferError } from '@kiwi-wallet/blockchain-sdk';
import { WalletError } from '@kiwi-wallet/wallet-core';

import { CODES, FROM_SITE, type Problem, type SiteMessage, type SiteReply } from '../page/wire.ts';
import { type InTurn, Later, ServiceError } from './requests.ts';
import type { WalletService } from './service.ts';
import type { SitePage } from './site-memory.ts';
import { SiteError } from './site-methods.ts';
import { isSiteOrigin } from './site-settings.ts';

type Sender = Pick<
  chrome.runtime.MessageSender,
  'id' | 'origin' | 'tab' | 'frameId' | 'documentId'
>;

/** More than the relay lets through. Whoever sends more is not the relay. */
const MAX_REQUEST = 600_000;

/**
 * Answers messages that the relay passes on for a website, and ignores everyone else. The browser says which website
 * it is, so a page cannot pretend to be another one. Messages of Kiwi's own pages are for the other listener.
 */
export function createSiteListener(
  service: Pick<WalletService, 'answerSite'>,
  id: string,
  inTurn: InTurn,
): (message: unknown, sender: Sender, answer: (reply: SiteReply) => void) => boolean {
  return (message, sender, answer) => {
    const page = readPage(sender, id);
    const asked = readMessage(message);
    if (!page || !asked) return false;
    void attempt(async () => {
      const first = await inTurn(() => service.answerSite(page, asked));
      return first instanceof Later ? first.run(inTurn) : first;
    }).then(answer);
    // Keeps the channel open until the answer is ready.
    return true;
  };
}

function readPage(sender: Sender, id: string): SitePage | undefined {
  const { origin, tab, frameId, documentId } = sender;
  // Only the page itself, and not what others have put into it.
  if (sender.id !== id || frameId !== 0 || !isSiteOrigin(origin)) return undefined;
  if (tab?.id === undefined || documentId === undefined) return undefined;
  return { tab: tab.id, document: documentId, origin };
}

/** Accepts only messages that look exactly as the relay makes them. */
function readMessage(message: unknown): SiteMessage | undefined {
  if (typeof message !== 'object' || message === null) return undefined;
  const { from, kind, id, method, params, isInUse } = message as Record<string, unknown>;
  if (from !== FROM_SITE) return undefined;
  if (kind === 'leave') return { from, kind };
  if (typeof id !== 'string' || id.length !== 36 || typeof isInUse !== 'boolean') return undefined;
  if (kind === 'remind') return { from, kind, id, isInUse };
  const isValid = kind === 'ask' && typeof method === 'string';
  if (!isValid || JSON.stringify([method, params]).length > MAX_REQUEST) return undefined;
  return { from, kind, id, method, params, isInUse };
}

async function attempt(action: () => Promise<SiteReply>): Promise<SiteReply> {
  try {
    return await action();
  } catch (error) {
    return { error: toProblem(error) };
  }
}

/** What a website or an app gets to know about an error. */
export function toProblem(error: unknown): Problem {
  if (error instanceof SiteError) return { code: error.code, message: error.message };
  // What a contract or a server said about the website's own question. The website could have asked it directly.
  if (error instanceof Reverted) {
    const { said, data } = error;
    return {
      code: 3,
      message: said || 'execution reverted',
      ...(data === undefined ? {} : { data }),
    };
  }
  if (error instanceof NetworkError && error.code === 'no-server') {
    const reason = error.problems.find(({ kind, said }) => kind === 'refused' && said !== '');
    const message = reason?.said ?? 'No server of this network has answered.';
    return { code: CODES.failed, message };
  }
  if ([WalletError, NetworkError, TransferError].some((kind) => error instanceof kind)) {
    return { code: CODES.invalidParams, message: (error as Error).message };
  }
  if (error instanceof ServiceError) {
    return { code: CODES.unauthorized, message: 'The user has not allowed this.' };
  }
  // Nothing more, because it could be about the wallet.
  return { code: CODES.failed, message: 'Something went wrong in Kiwi.' };
}

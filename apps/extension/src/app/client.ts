import type { Answer, ErrorCode, Fields, Reply, RequestName } from '../protocol.ts';

/** What the service worker answers when it cannot do something. The message can be shown as it is. */
export class RequestError extends Error {
  override readonly name = 'RequestError';
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** Asking these twice does no harm. They change nothing, or notice that it is the second time. */
const REPEATABLE: ReadonlySet<RequestName> = new Set<RequestName>([
  'acceptSiteRequest',
  'addNfts',
  'approve',
  'chooseCollection',
  'endElsewhere',
  'examineSiteRequest',
  'findKiwi3Money',
  'findListedTokens',
  'findNfts',
  'followActivity',
  'getActivity',
  'getApprovals',
  'getBackupFile',
  'getBalances',
  'getLatestBlock',
  'getNft',
  'getNftPermissions',
  'getNftPicture',
  'getNfts',
  'getNotifications',
  'getOtherDevices',
  'getPayments',
  'getPortfolio',
  'getPrices',
  'getSiteInTab',
  'getSiteRequest',
  'getSites',
  'getState',
  'getTokens',
  'getTransferFee',
  'identifyServer',
  'inspectServer',
  'lookUpToken',
  'prepareNftRevoke',
  'prepareNftTransfer',
  'prepareReplacement',
  'prepareRevoke',
  'prepareTransfer',
  'previewKiwi3Accounts',
  'rejectSiteRequest',
  'removeNft',
  'setNotifications',
  'syncNow',
]);

/** Asks the service worker for something. Only it receives this, because no page listens for messages. */
export async function send<N extends RequestName>(name: N, fields: Fields<N>): Promise<Answer<N>> {
  const ask = (): Promise<Reply | undefined> =>
    // An error here means that the browser stopped the service worker before it had answered.
    chrome.runtime.sendMessage({ name, fields }).catch(() => undefined);
  const reply = (await ask()) ?? (REPEATABLE.has(name) ? await ask() : undefined);
  if (!reply) throw new RequestError('unexpected', 'Kiwi did not answer. Please try again.');
  if (!reply.ok) throw new RequestError(reply.code, reply.message);
  return reply.answer as Answer<N>;
}

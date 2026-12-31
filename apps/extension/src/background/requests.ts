import type { Answer, ErrorCode, Fields, RequestName } from '../protocol.ts';

/** A request that cannot be done now, although it is well formed. */
export class ServiceError extends Error {
  override readonly name = 'ServiceError';
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** Waits until no other request is using the wallet, and keeps others waiting until the action is done. */
export type InTurn = <T>(action: () => Promise<T>) => Promise<T>;

/** Requests wait for each other: two that change the wallet at the same time would undo each other's changes. */
export function takeTurns(): InTurn {
  let last: Promise<unknown> = Promise.resolve();
  return (action) => {
    const result = last.then(action);
    last = result.catch(() => undefined);
    return result;
  };
}

/**
 * The part of a request that waits for a server. It no longer has the wallet to itself, so other requests can
 * go on. To store something afterwards, it has to wait for its turn again.
 */
export class Later<T> {
  readonly run: (inTurn: InTurn) => Promise<T>;

  constructor(run: (inTurn: InTurn) => Promise<T>) {
    this.run = run;
  }
}

type AsksServers =
  | 'acceptSiteRequest'
  | 'addNfts'
  | 'addToken'
  | 'approve'
  | 'connectAccount'
  | 'connectServices'
  | 'disconnectAccount'
  | 'disconnectServices'
  | 'endElsewhere'
  | 'examineSiteRequest'
  | 'findKiwi3Money'
  | 'findListedTokens'
  | 'findNfts'
  | 'followActivity'
  | 'getApprovals'
  | 'getBalances'
  | 'getLatestBlock'
  | 'getNft'
  | 'getNftPermissions'
  | 'getNftPicture'
  | 'getNfts'
  | 'getNotifications'
  | 'getOtherDevices'
  | 'getPayments'
  | 'getPortfolio'
  | 'getPrices'
  | 'getSiteRequest'
  | 'getTransferFee'
  | 'identifyServer'
  | 'inspectServer'
  | 'linkApp'
  | 'lookUpToken'
  | 'prepareNftRevoke'
  | 'prepareNftTransfer'
  | 'prepareReplacement'
  | 'prepareRevoke'
  | 'prepareTransfer'
  | 'setNotifications'
  | 'startSync'
  | 'stopSync'
  | 'syncNow';

/** How to answer each request. */
export type Handlers = {
  [N in RequestName]: (
    fields: Fields<N>,
  ) => Promise<N extends AsksServers ? Later<Answer<N>> : Answer<N>>;
};

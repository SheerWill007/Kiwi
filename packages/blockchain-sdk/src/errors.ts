export type NetworkErrorCode =
  | 'network-exists'
  | 'network-limit'
  | 'network-missing'
  | 'network-name'
  | 'network-symbol'
  | 'no-server'
  | 'server-address'
  | 'server-chain';

/** A problem that the user can do something about. The message can be shown as it is. */
export class NetworkError extends Error {
  override readonly name = 'NetworkError';
  readonly code: NetworkErrorCode;
  /** What went wrong with each server that was asked. */
  readonly problems: readonly ServerProblem[];

  constructor(code: NetworkErrorCode, message: string, problems: readonly ServerProblem[] = []) {
    super(message);
    this.code = code;
    this.problems = problems;
  }
}

export type TransferErrorCode =
  | 'already-done'
  | 'amount'
  | 'nft'
  | 'nft-id'
  | 'not-enough'
  | 'not-enough-for-fee'
  | 'recipient'
  | 'request'
  | 'token'
  | 'would-fail';

/** Why something cannot be sent. The message can be shown as it is. */
export class TransferError extends Error {
  override readonly name = 'TransferError';
  readonly code: TransferErrorCode;

  constructor(code: TransferErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export type ServicesErrorCode =
  | 'services-busy'
  | 'services-conflict'
  | 'services-offline'
  | 'services-refused'
  | 'services-signed-out';

/** Something about the optional server. The message can be shown as it is, and the wallet works without it. */
export class ServicesError extends Error {
  override readonly name = 'ServicesError';
  readonly code: ServicesErrorCode;

  constructor(code: ServicesErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * - `silent`: no answer, or not in time
 * - `limit`: too many requests
 * - `nonsense`: an answer that cannot be right
 * - `chain`: a server for another network
 * - `refused`: the server does not want to answer this request
 */
export type Problem = 'silent' | 'limit' | 'nonsense' | 'chain' | 'refused';

/** Something is wrong with one server. Another one may do better. */
export class ServerProblem extends Error {
  override readonly name = 'ServerProblem';
  readonly kind: Problem;
  /** What the server said, in lowercase. Only to recognise the reason: it can say anything, so it is never shown. */
  readonly said: string;

  constructor(kind: Problem, said = '') {
    super(kind);
    this.kind = kind;
    this.said = said;
  }
}

/** A contract said no. Every other server would say the same. */
export class Reverted extends Error {
  override readonly name = 'Reverted';
  /** The reason in the words of the server and of the contract. Only for websites that asked, never shown. */
  readonly said: string;
  readonly data: string | undefined;

  constructor(said = '', data?: string) {
    super('Reverted');
    this.said = said;
    this.data = data;
  }
}

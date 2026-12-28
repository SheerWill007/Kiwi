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

  constructor(code: NetworkErrorCode, message: string) {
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
  /** The network this server really is on, if that is the problem. */
  readonly chainId: number | undefined;

  constructor(kind: Problem, chainId?: number) {
    super(kind);
    this.kind = kind;
    this.chainId = chainId;
  }
}

/** A contract said no. Every other server would say the same. */
export class Reverted extends Error {
  override readonly name = 'Reverted';
}

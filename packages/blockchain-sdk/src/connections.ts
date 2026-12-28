import { NetworkError, type Problem, Reverted, ServerProblem } from './errors.ts';
import type { Network } from './networks.ts';
import { readChainId, readNumber } from './read.ts';
import { requestFrom, type RequestOptions } from './request.ts';
import { checkServerAddress } from './server-address.ts';

/** Asks a network something. `read` checks the answer, and refuses what cannot be right. */
export type Ask = <T>(
  method: string,
  params: readonly unknown[],
  read: (answer: unknown) => T,
) => Promise<T>;

type Reachable = Pick<Network, 'name' | 'chainId' | 'servers'>;

/** How one server of a network is doing. */
export type ServerReport =
  | { readonly status: 'works'; readonly block: number }
  | { readonly status: 'chain'; readonly chainId: number }
  | { readonly status: Exclude<Problem, 'chain'> };

interface Options extends RequestOptions {
  readonly now?: () => number;
}

/** How long a server is left alone after a problem, if there is another one. */
const REST = 30_000;
/** How long a server is trusted to still be on the same network. */
const CHECKED_FOR = 60_000;

const WHAT_IS_WRONG: Record<Problem, string> = {
  silent:
    'This server does not answer Kiwi. If it is your own node, it has to accept requests from browsers.',
  limit: 'This server gets too many requests right now. Try again in a minute.',
  nonsense: 'This address does not answer like a blockchain server.',
  chain: 'This server is on another network.',
  refused: 'This server refuses to answer. Does its address need a key?',
};

/**
 * Connects to networks. It remembers which servers work, but only to save time: this memory can be lost at any
 * moment without harm.
 */
export class Connections {
  readonly #options: RequestOptions;
  readonly #now: () => number;
  readonly #restUntil = new Map<string, number>();
  readonly #checks = new Map<
    string,
    { readonly until: number; readonly chainId: Promise<number> }
  >();

  constructor({ now = Date.now, ...options }: Options = {}) {
    this.#now = now;
    this.#options = options;
  }

  /**
   * Asks the servers of a network, one after the other, until one gives an answer that `read` accepts. Each has
   * to be on the right network first.
   */
  async ask<T>(
    { name, chainId, servers }: Reachable,
    method: string,
    params: readonly unknown[],
    read: (answer: unknown) => T,
  ): Promise<T> {
    const problems: ServerProblem[] = [];
    for (const server of this.#restingLast(servers)) {
      try {
        await this.#requireChain(server, chainId);
        const answer = read(await requestFrom(server, method, params, this.#options));
        this.#restUntil.delete(server);
        return answer;
      } catch (error) {
        if (error instanceof Reverted) throw error;
        const problem = error instanceof ServerProblem ? error : new ServerProblem('nonsense');
        problems.push(problem);
        // A server that refuses one request may be fine for all others.
        if (problem.kind !== 'refused') this.#restUntil.set(server, this.#now() + REST);
      }
    }
    if (problems.length > 0 && problems.every(({ kind }) => kind === 'chain')) {
      throw new NetworkError('server-chain', `The server is not on ${name}, so Kiwi won’t use it.`);
    }
    throw new NetworkError('no-server', `No server for ${name} gave a useful answer.`, problems);
  }

  /** A way to ask one network. */
  to(network: Reachable): Ask {
    return (method, params, read) => this.ask(network, method, params, read);
  }

  /** The number of the latest block. Getting one shows that the network can be reached. */
  latestBlock(network: Network): Promise<number> {
    return this.ask(network, 'eth_blockNumber', [], readNumber);
  }

  /** Asks one server of a network how it is doing. */
  async inspect(server: string, chainId: number): Promise<ServerReport> {
    try {
      const real = await this.#chainIdOf(server);
      if (real !== chainId) return { status: 'chain', chainId: real };
      const block = await requestFrom(server, 'eth_blockNumber', [], this.#options);
      return { status: 'works', block: readNumber(block) };
    } catch (error) {
      const kind = error instanceof ServerProblem ? error.kind : 'nonsense';
      return { status: kind === 'chain' ? 'nonsense' : kind };
    }
  }

  /** Asks a server that the user typed which network it is on. */
  async identify(address: string): Promise<number> {
    const server = checkServerAddress(address);
    try {
      return await this.#chainIdOf(server);
    } catch (error) {
      const kind = error instanceof ServerProblem ? error.kind : 'nonsense';
      throw new NetworkError('no-server', WHAT_IS_WRONG[kind]);
    }
  }

  async #chainIdOf(server: string): Promise<number> {
    return readChainId(await requestFrom(server, 'eth_chainId', [], this.#options));
  }

  #restingLast(servers: readonly string[]): string[] {
    const rest = (server: string) => Math.max(0, (this.#restUntil.get(server) ?? 0) - this.#now());
    return [...servers].sort((one, other) => rest(one) - rest(other));
  }

  async #requireChain(server: string, chainId: number): Promise<void> {
    let check = this.#checks.get(server);
    if (!check || check.until <= this.#now()) {
      check = { until: this.#now() + CHECKED_FOR, chainId: this.#chainIdOf(server) };
      this.#checks.set(server, check);
    }
    try {
      const real = await check.chainId;
      if (real !== chainId) throw new ServerProblem('chain');
    } catch (error) {
      this.#checks.delete(server);
      throw error;
    }
  }
}

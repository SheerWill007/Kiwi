import { BUILT_IN, Connections, listTokens } from '@kiwi-wallet/blockchain-sdk';

import { fakeChain } from './fake-chain.ts';

/** An internet with only the servers that tests put there. The built-in ones are there from the start. */
export function fakeInternet(now?: () => number) {
  const chains = new Map<number, ReturnType<typeof fakeChain>>();
  /** The blockchain with this chain ID. All servers of a network show the same one. */
  const chain = (chainId: number) => {
    const known = chains.get(chainId);
    if (known) return known;
    const created = fakeChain(chainId);
    for (const token of listTokens({}, chainId)) created.addToken(token);
    chains.set(chainId, created);
    return created;
  };
  const servers = new Map(
    BUILT_IN.flatMap(({ servers, chainId }) =>
      servers.map((server): [string, number] => [server, chainId]),
    ),
  );
  /** Everything that was asked, as "host method". */
  const asked: string[] = [];

  const fetch: typeof globalThis.fetch = async (url, request) => {
    const address = url as string;
    const { method, params } = JSON.parse(request?.body as string) as {
      method: string;
      params: unknown[];
    };
    asked.push(`${new URL(address).host} ${method}`);
    const chainId = servers.get(address);
    if (chainId === undefined) throw new TypeError('Failed to fetch');
    const answer = chain(chainId).answers[method];
    const result: unknown =
      typeof answer === 'function'
        ? await (answer as (params: unknown[]) => unknown)(params)
        : answer;
    const body =
      result === undefined || result instanceof Error
        ? { error: { code: -32000, message: result?.message ?? 'no such method' } }
        : { result };
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }));
  };

  return {
    asked,
    chain,
    connections: new Connections({ fetch, ...(now && { now }) }),
    add: (address: string, chainId: number) => servers.set(address, chainId),
    remove: (address: string) => servers.delete(address),
    disconnect: () => {
      servers.clear();
    },
  };
}

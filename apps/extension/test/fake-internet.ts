import { BUILT_IN, Connections } from '@kiwi-wallet/blockchain-sdk';

type Answers = Record<string, unknown>;

/** A server that works, on the network with this chain ID. */
const works = (chainId: number): Answers => ({
  eth_chainId: `0x${chainId.toString(16)}`,
  eth_blockNumber: '0x3e8',
  eth_estimateGas: '0x5208',
  eth_feeHistory: { baseFeePerGas: ['0x3b9aca00'], reward: [], gasUsedRatio: [] },
  eth_call: '0x',
});

/** An internet with only the servers that tests put there. The built-in ones are there from the start. */
export function fakeInternet(now?: () => number) {
  const servers = new Map(
    BUILT_IN.flatMap(({ servers, chainId }) =>
      servers.map((server): [string, Answers] => [server, works(chainId)]),
    ),
  );
  /** Everything that was asked, as "host method". */
  const asked: string[] = [];
  /** While this is set, every server waits for it before it answers. */
  const pause: { until?: Promise<void> } = {};

  const fetch: typeof globalThis.fetch = async (url, request) => {
    const address = url as string;
    const { method } = JSON.parse(request?.body as string) as { method: string };
    asked.push(`${new URL(address).host} ${method}`);
    await pause.until;
    const answers = servers.get(address);
    if (!answers) throw new TypeError('Failed to fetch');
    const answer = answers[method];
    const result = answer === undefined ? { error: { code: -32601 } } : { result: answer };
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, ...result }));
  };

  return {
    asked,
    pause,
    connections: new Connections({ fetch, ...(now && { now }) }),
    add: (address: string, chainId: number) => servers.set(address, works(chainId)),
    remove: (address: string) => servers.delete(address),
    disconnect: () => {
      servers.clear();
    },
  };
}

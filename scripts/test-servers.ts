// Asks every default server whether it still works, calculates a fee on every network, and compares the list of
// verified tokens with their contracts. Run it by hand with `pnpm test:servers`, before a release or when a
// network seems to be down. It is not part of CI, because servers of other people should not decide whether our
// code passes. It sends no address of any user.

import {
  type Ask,
  BUILT_IN,
  Connections,
  listNetworks,
  listTokens,
  lookUpToken,
  type Network,
  transferFee,
} from '../packages/blockchain-sdk/src/index.ts';
import { DEFAULT_SETTINGS } from '../packages/blockchain-sdk/src/settings.ts';

let problems = 0;

async function describeServer(network: Network, server: string): Promise<string> {
  const report = await new Connections().inspect(server, network.chainId);
  // Every server has to be able to calculate a fee alone, because it is the only one left if the other fails.
  const alone = { ...network, servers: [server] };
  const fee = await transferFee(new Connections(), alone).catch(() => undefined);
  if (report.status !== 'works' || fee === undefined) problems += 1;
  const block = report.status === 'works' ? `block ${String(report.block)}` : '';
  const costs = `transfer costs ${fee ?? 'no answer'} ${network.symbol}`;
  return `  ${report.status.padEnd(8)} ${new URL(server).host.padEnd(38)} ${block.padEnd(17)} ${costs}`;
}

async function compareTokens(ask: Ask, chainId: number): Promise<string> {
  const tokens = listTokens({}, chainId);
  const results = await Promise.all(
    tokens.map(async ({ address, symbol, decimals }) => {
      const real = await lookUpToken(ask, address).catch(() => undefined);
      // Kiwi calls bridged tokens "USDC.e", and Tether writes one of its names with a special T.
      const hasName = real?.symbol.replace('₮', 'T') === symbol.replace('.e', '');
      return hasName && real.decimals === decimals ? [] : [symbol];
    }),
  );
  const wrong = results.flat();
  problems += wrong.length;
  return wrong.length === 0
    ? `  all ${String(tokens.length)} tokens match their contracts`
    : `  THESE TOKENS DO NOT MATCH THEIR CONTRACTS: ${wrong.join(', ')}`;
}

const results = await Promise.all(
  listNetworks(DEFAULT_SETTINGS).map(async (network) => {
    const lines = await Promise.all([
      ...network.servers.map((server) => describeServer(network, server)),
      compareTokens(new Connections().to(network), network.chainId),
    ]);
    return `${network.name} (${String(network.chainId)})\n${lines.join('\n')}`;
  }),
);

console.log(results.join('\n'));
const summary = problems === 0 ? 'no problems' : `${String(problems)} problems`;
console.log(`\n${String(BUILT_IN.length)} networks, ${summary}`);
process.exitCode = problems === 0 ? 0 : 1;

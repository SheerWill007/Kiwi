// Asks every default server whether it still works, and calculates a fee on every network. Run it by hand with
// `pnpm test:servers`, before a release or when a network seems to be down. It is not part of CI, because
// servers of other people should not decide whether our code passes. It sends no address of any user.

import {
  BUILT_IN,
  Connections,
  listNetworks,
  transferFee,
} from '../packages/blockchain-sdk/src/index.ts';
import { DEFAULT_SETTINGS } from '../packages/blockchain-sdk/src/settings.ts';

const networks = listNetworks(DEFAULT_SETTINGS);
let problems = 0;

const results = await Promise.all(
  networks.map(async (network) => {
    const lines = await Promise.all(
      network.servers.map(async (server) => {
        const report = await new Connections().inspect(server, network.chainId);
        if (report.status !== 'works') problems += 1;
        const detail = report.status === 'works' ? `block ${String(report.block)}` : '';
        return `  ${report.status.padEnd(8)} ${new URL(server).host.padEnd(38)} ${detail}`;
      }),
    );
    // Every server has to be able to calculate a fee alone, because it is the only one left if the other fails.
    const fees = await Promise.all(
      network.servers.map((server) =>
        transferFee(new Connections(), { ...network, servers: [server] }).catch(() => {
          problems += 1;
          return 'no answer';
        }),
      ),
    );
    return `${network.name} (${String(network.chainId)})\n${lines
      .map((line, at) => `${line.padEnd(66)} transfer costs ${fees[at] ?? ''} ${network.symbol}`)
      .join('\n')}`;
  }),
);

console.log(results.join('\n'));
console.log(
  `\n${String(BUILT_IN.length)} networks, ${problems === 0 ? 'no problems' : `${String(problems)} problems`}`,
);
process.exitCode = problems === 0 ? 0 : 1;

// Copies the networks and tokens that Kiwi knows to the backend, so that both sides always mean the same ones.
// Run it with `pnpm generate:lists` after a change. A test fails if the copy is out of date.

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { BUILT_IN } from '../packages/blockchain-sdk/src/networks.ts';
import { VERIFIED } from '../packages/blockchain-sdk/src/token-list.ts';

export const COPY = fileURLToPath(new URL('../backend/common/lists.json', import.meta.url));

export const lists = (): string =>
  `${JSON.stringify(
    BUILT_IN.map(({ chainId, name, symbol, servers, isTest }) => ({
      chainId,
      name,
      symbol,
      servers,
      isTest,
      tokens: VERIFIED[chainId] ?? [],
    })),
    null,
    2,
  )}\n`;

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(COPY, lists());

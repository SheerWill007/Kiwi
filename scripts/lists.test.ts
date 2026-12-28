import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

import { COPY, lists } from './lists.ts';

test('the backend knows the same networks and tokens as the wallet', () => {
  const copy = readFileSync(COPY, 'utf8').replaceAll('\r\n', '\n');
  expect(copy === lists(), 'Out of date. Run: pnpm generate:lists').toBe(true);
});

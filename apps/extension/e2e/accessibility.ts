import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect } from 'vitest';

import type { Browser, Page } from './browser.ts';

export const POPUP = { width: 360, height: 600 };

const AXE = readFileSync(fileURLToPath(import.meta.resolve('axe-core/axe.min.js')), 'utf8');

/** Checks what a page shows right now. Unlike the simulated browser, Chrome can measure colours. */
export async function expectNoProblems(page: Page, what?: string) {
  // Halfway through a change of colour, text has too little contrast. Without motion, nothing is ever halfway.
  const setMedia = (features: object[]) => page.send('Emulation.setEmulatedMedia', { features });
  await setMedia([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  // Until the screen has what it wants to show.
  await new Promise((resolve) => setTimeout(resolve, 350));
  await page.evaluate(`${AXE}; undefined`);
  const problems = await page.evaluate<string[]>(
    `axe.run().then(({ violations }) => violations.map(({ id, nodes }) => id + ' at ' + nodes[0].target))`,
  );
  await setMedia([]);
  expect(problems, what).toEqual([]);
}

/** Checks screens in the popup and in a tab. */
export async function expectAccessible(browser: Browser, tab: Page, paths: readonly string[]) {
  const popup = await browser.open('popup.html', POPUP);
  await popup.see('link', 'Kiwi Wallet, start page');
  const check = async (page: Page) => {
    for (const path of paths) {
      await page.go(path);
      await expectNoProblems(page, path);
    }
  };
  await Promise.all([check(tab), check(popup)]);
  await popup.close();
}

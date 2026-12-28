import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect } from 'vitest';

import type { Browser, Page } from './browser.ts';

export const POPUP = { width: 360, height: 600 };

const AXE = readFileSync(fileURLToPath(import.meta.resolve('axe-core/axe.min.js')), 'utf8');

/** Checks screens in the popup and in a tab. Unlike the simulated browser, Chrome can measure colours. */
export async function expectAccessible(browser: Browser, tab: Page, paths: readonly string[]) {
  const popup = await browser.open('popup.html', POPUP);
  await popup.see('link', 'Kiwi Wallet, start page');
  const check = async (page: Page) => {
    await page.evaluate(`${AXE}; undefined`);
    for (const path of paths) {
      await page.go(path);
      // Screens fade in, and half-faded text has too little contrast.
      await new Promise((resolve) => setTimeout(resolve, 350));
      const problems = await page.evaluate<string[]>(
        `axe.run().then(({ violations }) => violations.map(({ id, nodes }) => id + ' at ' + nodes[0].target))`,
      );
      expect(problems, path).toEqual([]);
    }
  };
  await Promise.all([check(tab), check(popup)]);
  await popup.close();
}

import { expect } from 'vitest';

import { type Browser, type Page, waitFor } from './browser.ts';

/** What a user does in the window where Kiwi asks them, in real Chrome. */
export const decisionsIn = (browser: Browser, wallet: Page) => ({
  /** Asks the service worker something, as Kiwi's own pages do. */
  async tell<T>(name: string, fields: object = {}): Promise<T> {
    const message = JSON.stringify({ name, fields });
    const reply = await wallet.evaluate<{ ok: boolean; answer: T }>(
      `chrome.runtime.sendMessage(${message})`,
    );
    expect(reply, name).toMatchObject({ ok: true });
    return reply.answer;
  },
  /** The window of Kiwi that shows what somebody wants. */
  async request(title: string, patience?: number): Promise<Page> {
    const window = await browser.window('request.html', patience);
    await window.see('heading', title);
    return window;
  },
  /** The button for yes works a moment after it has appeared, so that nobody clicks it by accident. */
  async accept(window: Page, action: string): Promise<void> {
    await waitFor(`the button "${action}" to work`, () =>
      window.evaluate<true | undefined>(
        `document.querySelector('[type=submit]:not([aria-disabled])') ? true : undefined`,
      ),
    );
    await window.click('button', action);
  },
  noWindow: () =>
    waitFor('the window to close', async () =>
      (await browser.count('request.html')) === 0 ? true : undefined,
    ),
});

/** Waits until a page says something. If it never does, the error tells what it says instead. */
export async function says(page: Page, text: string): Promise<void> {
  let last = '';
  try {
    await waitFor(`"${text}"`, async () => {
      last = await page.text();
      return last.includes(text) ? true : undefined;
    });
  } catch (error) {
    throw new Error(`${String(error)}. The page says: ${last}`, { cause: error });
  }
}

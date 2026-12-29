import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

import { build } from 'vite';

import { listen } from '../../../packages/blockchain-sdk/test/ports.ts';
import type { Browser, Page } from './browser.ts';

/**
 * A website that connects to wallets as real ones do. A script in its head runs before everything else on the page and
 * tries to get hold of the line between Kiwi's two scripts, as a hostile one would.
 */
const HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>A website</title>
    <script>
      window.stolen = [];
      window.addEventListener('message', (event) => window.stolen.push(...event.ports), true);
      window.wallets = [];
      window.events = [];
      window.addEventListener('eip6963:announceProvider', ({ detail }) => {
        if (window.wallets.includes(detail)) return;
        window.wallets.push(detail);
        for (const name of ['connect', 'disconnect', 'accountsChanged', 'chainChanged']) {
          detail.provider.on(name, (value) => window.events.push([name, value]));
        }
      });
      window.dispatchEvent(new Event('eip6963:requestProvider'));
      window.ask = (method, params) => {
        window.last = window.wallets[0].provider.request({ method, params }).then(
          (value) => ({ value }),
          ({ code, message, data }) => ({ code, message, data }),
        );
      };
    </script>
  </head>
  <body>
    <h1>A website</h1>
    <button type="button">Use this website</button>
    <script src="/viem.js" defer></script>
  </body>
</html>`;

export interface Result {
  readonly value?: unknown;
  readonly code?: number;
  readonly message?: string;
  readonly data?: unknown;
}

/** Puts viem into one file that a page can load. */
async function bundleViem(): Promise<string> {
  const entry = fileURLToPath(new URL('viem-page.ts', import.meta.url));
  const result = await build({
    configFile: false,
    logLevel: 'silent',
    publicDir: false,
    build: { write: false, lib: { entry, formats: ['iife'], name: 'page' } },
  });
  const [chunk] = [result].flat().flatMap((one) => ('output' in one ? one.output : []));
  if (chunk?.type !== 'chunk') throw new Error('viem was not bundled.');
  return chunk.code;
}

/** Serves that website on this computer. "localhost" and "127.0.0.1" are two different websites for a browser. */
export async function startSite() {
  const viem = await bundleViem();
  const server = createServer((request, response) => {
    const isScript = request.url === '/viem.js';
    response.setHeader('content-type', `text/${isScript ? 'javascript' : 'html'}; charset=utf-8`);
    response.end(isScript ? viem : HTML);
  });
  server.unref();
  const port = String(await listen(server));
  return {
    one: `http://127.0.0.1:${port}`,
    other: `http://localhost:${port}`,
    close: () => server.close(),
  };
}

/** Opens the website, and uses it once like a person. */
export async function visitSite(browser: Browser, url: string, isUsed = true) {
  const page = await browser.visit(url, { width: 900, height: 600 });
  await page.see('button', 'Use this website');
  if (isUsed) await page.click('button', 'Use this website');
  return new SitePage(page);
}

export class SitePage {
  readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  /** Asks the wallet something. The answer may take until somebody has decided. */
  start(method: string, params: unknown = []): Promise<void> {
    const code = `window.ask(${JSON.stringify(method)}, ${JSON.stringify(params)})`;
    return this.page.evaluate(`void ${code}`);
  }

  result(): Promise<Result> {
    return this.page.evaluate<Result>('window.last');
  }

  async ask(method: string, params: unknown = []): Promise<Result> {
    await this.start(method, params);
    return this.result();
  }

  /** What the website has heard without asking. */
  events(): Promise<[string, unknown][]> {
    return this.page.evaluate('window.events');
  }
}

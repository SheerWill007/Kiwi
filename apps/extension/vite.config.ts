import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { build, loadEnv, type Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/** What Chrome runs inside web pages. The manifest names these files. */
const PAGE_SCRIPTS = ['provider', 'relay'];

/** Scripts inside web pages cannot import anything, so each of them becomes a single file. */
function pageScripts(): Plugin {
  const pathOf = (name: string) => fileURLToPath(new URL(`src/page/${name}.ts`, import.meta.url));
  return {
    name: 'kiwi:page-scripts',
    apply: 'build',
    buildStart() {
      for (const name of [...PAGE_SCRIPTS, 'wire']) this.addWatchFile(pathOf(name));
    },
    async generateBundle({ minify }) {
      for (const name of PAGE_SCRIPTS) {
        const result = await build({
          configFile: false,
          logLevel: 'warn',
          publicDir: false,
          build: {
            write: false,
            minify: minify !== false,
            lib: { entry: pathOf(name), formats: ['iife'], name },
          },
        });
        const [chunk, ...others] = [result]
          .flat()
          .flatMap((one) => ('output' in one ? one.output : []));
        if (chunk?.type !== 'chunk' || others.length > 0)
          throw new Error(`${name} is not one file.`);
        this.emitFile({ type: 'asset', fileName: `${name}.js`, source: chunk.code });
      }
    },
  };
}

const PREFIX = 'KIWI_WALLETCONNECT_';
const PROJECT_ID = `${PREFIX}PROJECT_ID`;
const STAND_IN = `${PREFIX}STAND_IN`;

/** Which servers of WalletConnect to use, and who is asking. Without an ID, Kiwi does not show this at all. */
function walletConnect(mode: string) {
  const settings = loadEnv(mode, fileURLToPath(new URL('../..', import.meta.url)), PREFIX);
  const { [PROJECT_ID]: projectId = '', [STAND_IN]: standIn } = settings;
  if (!/^(?:[0-9a-f]{32})?$/.test(projectId)) {
    throw new Error(`${PROJECT_ID} has to be 32 digits and letters from a to f.`);
  }
  if (standIn === undefined) {
    const [relay, verify] = ['wss://relay.walletconnect.org', 'https://verify.walletconnect.org'];
    return { projectId, relay, verify };
  }
  // Only a test does that. A finished extension must never talk to another server than the real one.
  if (!/^127\.0\.0\.1:\d{1,5}$/.test(standIn)) throw new Error(`${STAND_IN} is only for tests.`);
  return { projectId, relay: `ws://${standIn}`, verify: `http://${standIn}` };
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss(), pageScripts()],
  define: { __WALLETCONNECT__: JSON.stringify(walletConnect(mode)) },
  build: {
    // The content security policy allows our own files only, so nothing may become a data: URL.
    assetsInlineLimit: 0,
    modulePreload: false,
    rolldownOptions: {
      input: {
        popup: 'popup.html',
        wallet: 'wallet.html',
        request: 'request.html',
        background: 'src/background/main.ts',
      },
      output: {
        // The manifest names the service worker, so its file cannot have a changing name.
        entryFileNames: ({ name }) =>
          name === 'background' ? 'background.js' : 'assets/[name]-[hash].js',
      },
    },
  },
  // These open whole screens and look for accessibility problems, which takes a while on a busy computer.
  test: { name: 'extension', environment: 'jsdom', testTimeout: 20_000 },
}));

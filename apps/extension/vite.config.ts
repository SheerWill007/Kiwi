import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { build, type Plugin } from 'vite';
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

export default defineConfig({
  plugins: [react(), tailwindcss(), pageScripts()],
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
});

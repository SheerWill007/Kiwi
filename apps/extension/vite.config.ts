import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    // The content security policy allows our own files only, so nothing may become a data: URL.
    assetsInlineLimit: 0,
    modulePreload: false,
    rolldownOptions: {
      input: { popup: 'popup.html', wallet: 'wallet.html', background: 'src/background/main.ts' },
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

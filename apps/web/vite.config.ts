import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    // The content security policy allows our own files only, so nothing may become a data: URL.
    assetsInlineLimit: 0,
    // Vite's helper for older browsers calls `fetch`. This site asks through the extension only.
    modulePreload: false,
  },
  test: { name: 'web', environment: 'jsdom', testTimeout: 20_000 },
});

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// In development the API runs separately; Vite forwards its paths, so the browser sees one origin, exactly like
// docker/nginx.conf does in production.
const api = process.env.API_PROXY_TARGET ?? 'http://127.0.0.1:4800';
const proxy = { '/v1': api, '/mcp': api, '/docs': api, '/health': api };

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@payvoy/core': fileURLToPath(new URL('../../packages/core/src/index.ts', import.meta.url)),
    },
  },
  server: { port: 5873, strictPort: true, proxy },
  preview: { port: 4873, proxy },
  build: { target: 'es2022', chunkSizeWarningLimit: 800 },
});

/// <reference types="vitest" />
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import path from 'path';

import type { Plugin } from 'vite';

function localQuotesApiPlugin(): Plugin {
  return {
    name: 'trajecta-local-quotes-api',
    configureServer(server) {
      server.middlewares.use('/api/quotes', async (req, res) => {
        try {
          const url = new URL(req.url || '/', 'http://localhost');
          const symbolsParam = url.searchParams.get('symbols') || '';
          const mod = await import('./api/quotes');
          const handler = mod.default;

          let statusCode = 200;
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          const mockRes = {
            setHeader(name: string, value: string) {
              headers[name] = value;
            },
            status(code: number) {
              statusCode = code;
              return mockRes;
            },
            json(body: unknown) {
              res.writeHead(statusCode, headers);
              res.end(JSON.stringify(body));
            },
            end() {
              res.writeHead(statusCode, headers);
              res.end();
            },
          };

          await handler({ method: req.method, query: { symbols: symbolsParam } }, mockRes);
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Quote proxy error' }));
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [vue(), localQuotesApiPlugin()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          supabase: ['@supabase/supabase-js'],
          xlsx: ['xlsx'],
          vendor: ['vue', 'dexie', 'date-fns', 'zod'],
        },
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/setupTests.ts'],
    testTimeout: 5000,
    hookTimeout: 5000,
    teardownTimeout: 3000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: [
        'src/core/use-cases/**',
        'src/core/domain/schemas/**',
        'src/shared/utils/**',
        'src/adapters/in/ingestion/**',
      ],
      thresholds: {
        lines: 90,
        functions: 90,
        branches: 70,
        statements: 90,
      },
    },
  },
});

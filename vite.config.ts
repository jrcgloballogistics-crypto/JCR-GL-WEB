import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

const API = process.env.SSCR_API ?? 'http://127.0.0.1:8787';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@shared': fileURLToPath(new URL('./shared', import.meta.url)),
    },
  },
  server: {
    port: Number(process.env.SSCR_WEB_PORT ?? 5173),
    strictPort: true, // a second copy fails clearly instead of moving to another port
    host: '127.0.0.1',
    proxy: {
      '/api': {
        target: API,
        changeOrigin: false,
        // API server not running: answer with a clear message instead of a bare 500
        configure: (proxy) => {
          proxy.on('error', (_err, _req, res) => {
            if (!('writeHead' in res) || res.headersSent || res.writableEnded) return;
            res.writeHead(503, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'The API server is not running. Start everything with "npm run dev" and check its messages.', code: 'api_down' }));
          });
        },
      },
    },
  },
  build: {
    // pdfmake + embedded Roboto fonts (~2.7 MB) is only downloaded when a PDF is opened
    chunkSizeWarningLimit: 3000,
    rollupOptions: {
      output: {
        manualChunks: { pdf: ['pdfmake/build/pdfmake', 'pdfmake/build/vfs_fonts'], xlsx: ['xlsx'] },
      },
    },
  },
});

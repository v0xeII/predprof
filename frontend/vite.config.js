import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Tesseract appends eng.traineddata.gz to the configured model directory.
  build: {
    rollupOptions: {
      output: {
        assetFileNames: asset => asset.names.includes('eng.traineddata.gz')
          ? 'assets/ocr-[hash]/[name][extname]'
          : 'assets/[name]-[hash][extname]',
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8000',
      '/uploads': 'http://127.0.0.1:8000',
    },
  },
  test: {
    // Component fixtures are local. HTTP contracts are tested directly in api/client.test.js.
    env: { VITE_DEMO: 'true' },
    environment: 'jsdom',
    globals: true,
    setupFiles: [],
  },
});

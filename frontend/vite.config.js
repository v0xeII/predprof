import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ command, mode }) => {
  const { VITE_DEMO } = loadEnv(mode, process.cwd(), 'VITE_');
  const demo = mode === 'test' || VITE_DEMO === 'true' || (command === 'serve' && VITE_DEMO !== 'false');
  const provider = new URL(demo ? './src/api/demo.js' : './src/api/http.js', import.meta.url);
  return {
    resolve: { alias: { '#meter-api': fileURLToPath(provider) } },
    plugins: [react(), tailwindcss()],
    // Tesseract appends eng.traineddata.gz to the configured model directory.
    build: {
      rollupOptions: {
        output: {
          // Браузер загружает React при входе и может сохранять его между
          // выпусками. Для первого перехода в историю сеть уже не нужна.
          manualChunks: { react: ['react', 'react-dom/client', 'react-router-dom'] },
          assetFileNames: (asset) =>
            asset.names.includes('eng.traineddata.gz')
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
      environment: 'jsdom',
      globals: true,
      setupFiles: [],
    },
  };
});

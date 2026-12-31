import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import { defineConfig } from 'vite';

if (existsSync('.env')) process.loadEnvFile('.env');
const apiPort = Number(process.env.PORT ?? 4000);
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react(), tailwind()],
  server: {
    host: '127.0.0.1', port: apiPort === 5173 ? 5174 : 5173, strictPort: true,
    proxy: { '/api': { target: `http://127.0.0.1:${apiPort}`, changeOrigin: true } }
  },
  build: { target: 'es2023' }
});

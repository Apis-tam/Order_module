import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

/**
 * The npm scripts run Vite with apps/web as the working directory; the API port comes from the
 * repository's .env (PORT, default 3000), the same file the API reads.
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '../..', '');
  const apiTarget = `http://127.0.0.1:${env.PORT ?? '3000'}`;
  const proxy = { '/api': { target: apiTarget, changeOrigin: true } };
  return {
    plugins: [react()],
    server: { port: 5173, proxy },
    preview: { port: 4173, proxy },
  };
});

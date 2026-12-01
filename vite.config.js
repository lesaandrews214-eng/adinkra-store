import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import { DEFAULT_PORT } from './config.js';

const projectRoot = dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, projectRoot, '');
  const proxyTarget = env.API_PROXY_TARGET || `http://127.0.0.1:${env.PORT || DEFAULT_PORT}`;
  let proxyUrl;
  try { proxyUrl = new URL(proxyTarget); } catch { throw new Error('API_PROXY_TARGET must be a valid HTTP(S) URL.'); }
  if (!['http:', 'https:'].includes(proxyUrl.protocol)) throw new Error('API_PROXY_TARGET must be a valid HTTP(S) URL.');

  return {
    root: resolve(projectRoot, 'client'),
    envDir: projectRoot,
    base: '/app/',
    server: {
      proxy: {
        '/api': proxyTarget,
        '/uploads': proxyTarget
      }
    },
    build: {
      outDir: resolve(projectRoot, 'dist'),
      emptyOutDir: true,
      rollupOptions: {
        input: {
          app: resolve(projectRoot, 'client/index.html'),
          dashboard: resolve(projectRoot, 'client/dashboard.html')
        }
      }
    }
  };
});

import { defineConfig } from 'vite';

export default defineConfig({
  root: 'client',
  base: '/app/',
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:3000',
      '/uploads': 'http://127.0.0.1:3000'
    }
  },
  build: {
    outDir: '../dist',
    emptyOutDir: true
  }
});

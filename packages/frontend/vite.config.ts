import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const apiTarget = process.env.SOURCEPILOT_DEV_BACKEND || 'http://localhost:3010';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 3011,
    proxy: {
      '/ws/jobs': {
        target: apiTarget.replace(/^http/, 'ws'),
        ws: true,
      },
      '/api': {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});

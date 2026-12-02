import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.tsx', 'src/**/*.test.ts'],
    testTimeout: 30000,
    hookTimeout: 10000,
  },
});
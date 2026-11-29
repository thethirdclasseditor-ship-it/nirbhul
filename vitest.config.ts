import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const fromSrc = (subpath: string) =>
  fileURLToPath(new URL(`./src/${subpath}`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@config': fromSrc('config'),
      '@stores': fromSrc('stores'),
      '@features': fromSrc('features'),
      '@lib': fromSrc('lib'),
      '@db': fromSrc('db'),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    maxWorkers: 3,
  },
});

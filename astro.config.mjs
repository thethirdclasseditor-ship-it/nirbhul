import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import cloudflare from '@astrojs/cloudflare';

export default defineConfig({
  site: process.env.PUBLIC_SITE_URL || 'https://nirbhul-app.workers.dev',
  output: 'static',
  trailingSlash: 'never',
  compressHTML: true,
  integrations: [react()],
  adapter: cloudflare({
    imageService: 'passthrough',
    platformProxy: {
      enabled: true,
    },
  }),
  build: {
    inlineStylesheets: 'auto',
  },
  vite: {
    build: {
      sourcemap: 'hidden',
      target: 'es2022',
    },
  },
});

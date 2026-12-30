import { defineConfig } from 'cf/config';

// Static files only, without a Worker script. Workers Builds deploys main with `npm run cf:deploy`.
export default defineConfig({
  worker: {
    name: 'fx',
    compatibilityDate: '2026-12-01',
    domains: ['fx.datatins.com'],
    workersDev: false,
    assets: { notFoundHandling: '404-page' },
  },
});

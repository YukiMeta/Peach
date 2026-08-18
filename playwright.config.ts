import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  retries: process.env.CI ? 2 : 0,
  use: {
    baseURL: 'http://localhost:3000',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: [
    {
      // Fixture origin for URL-import tests. The dev server runs with
      // PEACH_ALLOW_PRIVATE=1 so it may fetch this localhost fixture —
      // never set that env in production.
      command: 'node tests/e2e/fixture-server.mjs',
      port: 3123,
      reuseExistingServer: true,
    },
    {
      // Local dev servers must run with PEACH_ALLOW_PRIVATE=1 for the
      // fixture-import tests to fetch http://localhost:3123. CI does this
      // via the command; locally `reuseExistingServer` takes the running
      // server as-is (so restart it with the env when tests fail on
      // "目标地址指向内网或本机").
      command: 'PEACH_ALLOW_PRIVATE=1 npm run dev',
      port: 3000,
      reuseExistingServer: true,
      timeout: 120_000,
    },
  ],
});

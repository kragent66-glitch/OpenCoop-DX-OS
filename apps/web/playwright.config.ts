// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { defineConfig, devices } from '@playwright/test';

// One secret for the dev server below and the forged cookies (tests/e2e/helpers/forged-session.ts); never used in production.
process.env.AUTH_SECRET ??= 'e2e-only-auth-secret-not-for-production';

const port = Number(process.env.E2E_PORT ?? 3100);
const baseURL = process.env.E2E_BASE_URL ?? `http://localhost:${port}`;

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: 'html',
  timeout: 120000,
  use: {
    baseURL,
    trace: 'on-first-retry',
    // The PWA service worker can hold the browser's six connections per host (next.config.js), and two CI runs hung on
    // a mini-app frame with sw.js still pending. No spec tests the service worker, so it stays out of the browser tests.
    serviceWorkers: 'block',
  },
  projects: [
    {
      name: 'setup',
      testMatch: /.*\.setup\.ts/,
    },
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['setup'],
    },
  ],
  // E2E_BASE_URL points at an app that is already running.
  webServer: process.env.E2E_BASE_URL ? undefined : {
    command: `npm run dev -- --port ${port}`,
    port,
    reuseExistingServer: !process.env.CI,
  },
});

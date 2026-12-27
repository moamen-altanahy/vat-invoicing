import { defineConfig, devices } from '@playwright/test';

// The browser suite runs against the real app and a real PostgreSQL: the webServer command starts
// both, so a test that saves an invoice is looking at the same code path a visitor uses.
export default defineConfig({
  testDir: './tests/e2e',
  timeout: 30_000,
  expect: { timeout: 7_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['json', { outputFile: 'playwright-report.json' }]] : 'list',
  use: {
    baseURL: process.env.BASE_URL || 'http://127.0.0.1:3117',
    trace: 'retain-on-failure',
  },
  webServer: process.env.BASE_URL
    ? undefined
    : {
        // Its own server on its own port, with its own database.
        command: 'node scripts/e2e-server.mjs',
        url: 'http://127.0.0.1:3117/health',
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        env: { ...process.env, PORT: '3117', WRITE_LIMIT_PER_HOUR: '100000' },
      },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});

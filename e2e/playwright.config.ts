import { defineConfig, devices } from '@playwright/test';

// Runs against a running stack: `make up` serves it on http://localhost:8081 (the CI default).
// CHROME_PATH lets the tests use an installed Chrome instead of Playwright's own browser download.
export default defineConfig({
  testDir: './tests',
  // The scenarios share one point of sale and its balance, so they run one after another.
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  timeout: 30_000,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }], ['junit', { outputFile: 'results/junit.xml' }]] : 'list',
  use: {
    baseURL: process.env.BASE_URL ?? 'http://localhost:8081',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    locale: 'es-CO',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {},
      },
    },
  ],
});

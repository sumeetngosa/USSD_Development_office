import { defineConfig } from '@playwright/test';

/**
 * §9.1: the callback only accepts allowlisted gateway addresses. This is the
 * documented, non-secret test address; the local app must allowlist it via
 * `ONTECH_GATEWAY_IPS` and requests carry it in `x-forwarded-for`.
 */
const E2E_GATEWAY_IP = '203.0.113.9';

const externalBaseUrl = process.env.E2E_BASE_URL?.trim();
const baseURL = externalBaseUrl || 'http://localhost:3000';

export default defineConfig({
  testDir: './tests/e2e',
  // Sessions and msisdns are unique per test, but one worker keeps the shared
  // development database predictable and the suite quick.
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'dot' : 'list',
  projects: [
    {
      name: 'chromium',
      use: { browserName: 'chromium' },
    },
  ],
  use: {
    baseURL,
    extraHTTPHeaders: {
      'x-forwarded-for': E2E_GATEWAY_IP,
    },
  },
  // Start the app locally unless the caller points at an already-running host.
  // Supabase configuration is inherited from the caller's environment; only the
  // non-secret gateway allowlist is added here.
  webServer: externalBaseUrl
    ? undefined
    : {
        command: 'npm run dev',
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        env: {
          ONTECH_GATEWAY_IPS: E2E_GATEWAY_IP,
        },
      },
});

import { defineConfig } from '@playwright/test'

// The browser page's own smoke test: a real Chromium loads the BUILT page from a
// local server that sends the headers in public/_headers, with the relay faked in
// the browser. It is separate from the root config because that one launches the
// Electron app (globalSetup, one worker, a retry) and this one needs none of it.
//
// No retries: a pass has to mean the first run passed.
export default defineConfig({
  testDir: './e2e',
  timeout: 120_000,
  retries: 0,
  // One per spec file; each has its own server.
  workers: 2,
  reporter: [['list']],
  use: { browserName: 'chromium', trace: 'retain-on-failure' },
})

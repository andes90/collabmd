import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  optimizeDeps: {
    include: ['@lezer/highlight', '@tiptap/pm/transform'],
  },
  test: {
    browser: {
      enabled: true,
      headless: true,
      instances: [
        { browser: process.env.COLLABMD_TEST_BROWSER || 'chromium' },
      ],
      provider: playwright({
        // Exercise scrollbar-driven layout changes, including diagram auto-fit.
        launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] },
      }),
    },
    include: ['tests/browser/**/*.browser.test.js'],
    reporters: process.env.CI ? ['default', 'github-actions'] : ['default'],
  },
});

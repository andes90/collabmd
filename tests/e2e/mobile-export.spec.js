import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, openFile, test, waitForExportPage, writeVaultFileAndResetCollab } from './helpers/app-fixture.js';

test.describe('mobile PDF export', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  for (const detached of [false, true]) {
    test(`prints without window.opener using the ${detached ? 'saved note' : 'live editor'}`, async ({ page, context, e2eServer }) => {
      const path = 'Mobile #1 & notes.md';
      await copyFile(join(import.meta.dirname, 'fixtures/renderer-lab/checkpoints.svg'), join(e2eServer.vaultDir, 'checkpoints.svg'));
      // Put an image well beyond the browser's lazy-loading distance.
      const content = '# Mobile document\n\nPrint this text.\n\n' + 'Paragraph.\n\n'.repeat(200) + '![[checkpoints.svg]]';
      await writeVaultFileAndResetCollab(page, { path, content });
      await openFile(page, path, { waitFor: 'preview' });
      await expect(page.locator('#previewContent h1')).toHaveText('Mobile document');
      if (!detached) {
        await page.locator('#previewContent p').first().tap();
        await page.keyboard.press('End');
        await page.keyboard.insertText(' Latest edit.');
      }
      await context.addInitScript((isolated) => {
        Object.defineProperty(window, 'opener', { value: null, configurable: true });
        if (isolated) Object.defineProperty(window, 'BroadcastChannel', { value: undefined });
        window.print = () => window.dispatchEvent(new Event('afterprint'));
      }, detached);
      const requests = [];
      context.on('request', (request) => requests.push(new URL(request.url()).pathname));
      const popupPromise = context.waitForEvent('page');
      await page.locator('#toolbarOverflowToggle').tap();
      await page.locator('#exportMenuGroup > summary').tap();
      await page.locator('#exportPdfBtn').tap();
      const popup = await popupPromise;
      await waitForExportPage(popup);
      expect(await popup.evaluate(() => window.opener === null)).toBe(true);
      await expect(popup.locator('#exportStatus')).toHaveText('Print dialog opened.');
      await expect(popup.locator('#exportContent')).toContainText('Print this text.');
      expect(await popup.locator('#exportContent img').evaluate((image) => image.naturalWidth)).toBe(480);
      expect(requests.some((url) => url.endsWith('/export/docx'))).toBe(false);
      if (detached) {
        await expect(popup.locator('#exportWarnings')).toContainText('last saved version');
      } else {
        await expect(popup.locator('#exportContent')).toContainText('Latest edit.');
        await expect(popup.locator('#exportWarningsSection')).toBeHidden();
        expect(requests.some((url) => url.endsWith('/file'))).toBe(false);
      }
    });
  }
});

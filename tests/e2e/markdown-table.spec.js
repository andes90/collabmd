import { expect, openFile, replaceEditorContent, test, waitForPreview } from './helpers/app-fixture.js';

test('wraps long Markdown table cells within the preview', async ({ page }) => {
  await openFile(page, 'sample-full.md', { waitFor: 'preview' });
  const identifier = 'x'.repeat(160);
  await replaceEditorContent(page, [
    '| Item | Description |',
    '| --- | --- |',
    `| Note | ${'A long sentence. '.repeat(20)} |`,
    `| Code | \`${identifier}\` |`,
  ].join('\n'));
  const wrapper = page.locator('#previewContent .table-wrapper');
  await expect(wrapper.locator('th')).toHaveText(['Item', 'Description']);
  await expect(wrapper.locator('code')).toHaveText(identifier);
  await wrapper.scrollIntoViewIfNeeded();
  expect(await wrapper.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  expect(await wrapper.getByText('Note', { exact: true }).evaluate((cell) => {
    const range = document.createRange();
    range.selectNodeContents(cell);
    return range.getClientRects().length;
  })).toBe(1);
});

test('resizes and resets individual preview columns without changing Markdown', async ({ page }) => {
  await openFile(page, 'sample-full.md', { waitFor: 'preview' });
  const table = '| Item | Details |\n| --- | --- |\n| One | Some details |';
  const markdown = [table, table].join('\n\n');
  await replaceEditorContent(page, markdown);
  const tables = page.locator('#previewContent .table-wrapper');
  const headers = tables.first().locator('th');
  await expect(tables).toHaveCount(2);
  await expect(headers).toHaveText(['Item', 'Details']);
  const handle = headers.first().getByRole('separator');
  await expect(handle).toBeVisible();
  const measure = () => headers.evaluateAll((cells) => cells.map((cell) => cell.offsetWidth));
  const [first, second] = await measure();
  const box = await handle.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 120, y, { steps: 6 });
  await page.mouse.up();
  await expect.poll(measure).toEqual([first + 120, second]);
  expect(await tables.first().evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await tables.last().locator('th').first().evaluate((el) => el.offsetWidth)).toBe(first);
  await page.reload();
  await expect.poll(measure).toEqual([first + 120, second]);
  const viewport = page.viewportSize();
  await page.setViewportSize({ ...viewport, width: viewport.width + 160 });
  await expect.poll(async () => (await measure())[1]).toBeGreaterThan(second);
  expect((await measure())[0]).toBe(first + 120);
  await page.setViewportSize(viewport);
  await expect.poll(measure).toEqual([first + 120, second]);
  const other = headers.last().getByRole('separator');
  await other.press('ArrowLeft');
  await expect.poll(measure).toEqual([first + 120, second - 16]);
  await handle.dblclick();
  await expect.poll(measure).toEqual([first, second - 16]);
  await other.press('Enter');
  await expect.poll(measure).toEqual([first, second]);
  await expect(page.locator('.cm-line')).toHaveText(markdown.split('\n'));
  await page.reload();
  await expect.poll(measure).toEqual([first, second]);
});

test('keeps the last column handle in view during keyboard resizing', async ({ page }) => {
  await openFile(page, 'sample-full.md');
  await replaceEditorContent(page, '| Item | Details |\n| --- | --- |\n| A | Text |');
  const handle = page.locator('#previewContent .table-wrapper').getByRole('separator', { name: 'Resize Details column' });
  await handle.press('ArrowRight');
  await expect(handle).toBeFocused();
  await expect(handle).toBeInViewport({ ratio: 0.95 });
});

test('keeps widths with their section and table when earlier tables disappear', async ({ page }) => {
  await openFile(page, 'sample-full.md');
  const table = (name) => `| Item | Details |\n| --- | --- |\n| ${name} | Text |`;
  const sections = [`## First\n\n${table('A')}`, `## Second\n\n${table('B')}`, table('C')];
  const tables = page.locator('#previewContent .table-wrapper');
  const header = (name) => tables.filter({ has: page.getByRole('cell', { name, exact: true }) }).locator('th').first();
  const width = (name) => header(name).evaluate((el) => el.offsetWidth);
  await replaceEditorContent(page, sections.slice(0, 2).join('\n\n'));
  await expect(tables).toHaveCount(2);
  await header('A').getByRole('separator').press('ArrowRight');
  await header('B').getByRole('separator').press('ArrowLeft');
  const secondWidth = await width('B');
  await replaceEditorContent(page, sections[1]);
  await expect(tables).toHaveCount(1);
  expect(await width('B')).toBe(secondWidth);
  await replaceEditorContent(page, sections.join('\n\n'));
  await expect(tables).toHaveCount(3);
  expect(await width('B')).toBe(secondWidth);
  await header('C').getByRole('separator').press('ArrowRight');
  const thirdWidth = await width('C');
  await replaceEditorContent(page, `## Second\n\n${table('C')}`);
  await expect(tables).toHaveCount(1);
  expect(await width('C')).toBe(thirdWidth);
});

test('preserves a drag interrupted by a collaborator editing the document', async ({ browser, page }) => {
  const peer = await browser.newPage();
  try {
    await openFile(page, 'sample-full.md');
    await openFile(peer, 'sample-full.md');
    const table = '| Item | Details |\n| --- | --- |\n| A | Text |';
    await replaceEditorContent(peer, table);
    const header = page.locator('#previewContent .table-wrapper th').first();
    const handle = header.getByRole('separator', { name: 'Resize Item column' });
    await expect(handle).toBeVisible();
    const initial = await header.evaluate((el) => el.offsetWidth);
    const box = await handle.boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 90, y, { steps: 4 });
    await expect.poll(() => header.evaluate((el) => el.offsetWidth)).toBe(initial + 90);
    await replaceEditorContent(peer, `${table}\n\nNew paragraph`);
    await expect(page.locator('#previewContent')).toContainText('New paragraph');
    await page.mouse.up();
    await expect.poll(() => header.evaluate((el) => el.offsetWidth)).toBe(initial + 90);
    await expect(peer.locator('#previewContent .preview-table-resized')).toHaveCount(0);
  } finally {
    await peer.close();
  }
});

test('keeps cells on one line when table wrapping is disabled in settings', async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem('collabmd-table-wrap', 'false'));
  await openFile(page, 'sample-full.md', { waitFor: 'preview' });

  const wrapper = page.locator('#previewContent .table-wrapper').first();
  await wrapper.scrollIntoViewIfNeeded();
  expect(await wrapper.locator('td').first().evaluate((cell) => getComputedStyle(cell).whiteSpace)).toBe('nowrap');
  expect(await page.evaluate(() => document.documentElement.dataset.tableWrap)).toBe('off');
});

test('table wrapping can be toggled from the settings dialog', async ({ page }) => {
  await openFile(page, 'sample-full.md', { waitFor: 'preview' });

  const cell = page.locator('#previewContent .table-wrapper').first().locator('td').first();
  await cell.scrollIntoViewIfNeeded();
  await expect(cell).not.toHaveCSS('white-space', 'nowrap');

  await page.locator('#toolbarOverflowToggle').click();
  await page.locator('#userSettingsBtn').click();
  await expect(page.locator('#userSettingsDialog')).toBeVisible();
  await page.locator('#settingsTableWrap').uncheck();
  await expect(page.locator('#previewContent .table-wrapper').first().locator('td').first()).toHaveCSS('white-space', 'nowrap');
  await page.locator('[data-user-settings-close]').click();

  await page.reload();
  await waitForPreview(page);
  await expect(page.locator('#previewContent .table-wrapper').first().locator('td').first()).toHaveCSS('white-space', 'nowrap');
});

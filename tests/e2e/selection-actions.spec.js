import { expect, openFile, setEditorSelection, test, waitForCollaborativeEditor, writeVaultFileAndResetCollab } from './helpers/app-fixture.js';

async function setup(page, content) {
  const path = 'selection.md';
  await writeVaultFileAndResetCollab(page, { path, content });
  await openFile(page, path);
  await waitForCollaborativeEditor(page);
  return page.locator('#previewContent');
}

async function selectTarget(page, paragraph) {
  await expect(paragraph).toHaveText('Before target after');
  const { left, right, y } = await paragraph.evaluate((element) => {
    const range = document.createRange();
    range.setStart(element.firstChild, 7);
    range.setEnd(element.firstChild, 13);
    const rect = range.getBoundingClientRect();
    return { left: rect.left, right: rect.right, y: rect.y + rect.height / 2 };
  });
  await page.mouse.move(right - 1, y);
  await page.mouse.down();
  await page.mouse.move(left + 1, y, { steps: 8 });
  await expect(page.locator('.selection-actions')).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.getSelection().toString())).toBe('target');
}

test('offers one selection toolbar and keeps the selection in its original pane', async ({ page }) => {
  const root = await setup(page, 'Before target after');
  const source = page.locator('#editorContainer .cm-content');
  const popup = page.getByRole('group', { name: 'Selection formatting' });
  const bold = popup.getByRole('button', { name: 'Bold selection' });
  await setEditorSelection(page, 'target');
  await expect(popup).toBeVisible();
  await bold.click();
  await expect(source).toHaveText('Before **target** after');
  await expect(source).toBeFocused();
  await expect(bold).toHaveAttribute('aria-pressed', 'true');
  await expect(root.locator('strong')).toHaveText('target');
  await bold.click();
  await expect(root.locator('strong')).toHaveCount(0);
  await expect(source).toHaveText('Before target after');
  await page.keyboard.press('ArrowRight');
  await expect(popup).toBeHidden();
  await expect(root).toHaveAttribute('data-render-phase', 'ready');
  const paragraph = root.locator('p');
  await selectTarget(page, paragraph);
  await expect(root.getByRole('group', { name: 'Selection formatting' })).toBeVisible();
  await popup.getByRole('button', { name: 'Italic selection' }).click();
  await expect(paragraph.locator('em')).toHaveText('target');
  await expect(root.locator('.tiptap')).toBeFocused();
  await expect(popup).toHaveCount(1);
  await expect(popup.locator('[aria-pressed="true"]')).toHaveAccessibleName('Italic selection');
  await popup.getByRole('button', { name: 'Comment on selected preview text' }).click();
  await expect(page.locator('.comment-card-input')).toBeFocused();
  await expect(popup).toBeHidden();
});

test('anchors a Visual comment to the selected occurrence while composing and reopening', async ({ page }) => {
  const root = await setup(page, 'Before target after target');
  await page.locator('.view-btn[data-view="preview"]').click();
  const paragraph = root.locator('p');
  await paragraph.click();
  await page.keyboard.press('End');
  for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowLeft');
  await page.getByRole('button', { name: 'Comment on selected preview text' }).click();
  const input = page.locator('.comment-card-input');
  await expect(input).toBeFocused();
  const highlight = root.locator('.comment-preview-highlight');
  const aligned = () => paragraph.evaluate((element) => {
    const range = document.createRange();
    range.setStart(element.firstChild, 20);
    range.setEnd(element.firstChild, 26);
    const text = range.getBoundingClientRect();
    const mark = document.querySelector('.comment-preview-highlight')?.getBoundingClientRect();
    return mark && Math.abs(mark.x - text.x) < 2 && Math.abs(mark.width - text.width) < 2;
  });
  await expect.poll(aligned).toBe(true);
  await expect(page.locator('.comment-card-quote')).toHaveText('target');
  await input.fill('Second occurrence');
  await page.getByRole('button', { name: 'Post comment' }).click();
  await expect(input).toBeHidden();
  await expect.poll(aligned).toBe(true);
  await page.locator('#commentsToggle').click();
  await page.locator('.comments-drawer-item').click();
  await expect(highlight).toHaveClass(/is-active/);
  await expect.poll(aligned).toBe(true);
  await expect.poll(async () => {
    const card = await page.locator('.comment-card').boundingBox();
    const mark = await highlight.boundingBox();
    return Math.abs(card.x - mark.x);
  }).toBeLessThan(2);
});

test('keeps a locked Visual selection across Markdown formatting anchored to the rendered words', async ({ page }) => {
  const root = await setup(page, 'First **target** here and **target** here.');
  await page.locator('#previewLock').click();
  const paragraph = root.locator('p');
  await paragraph.evaluate((element) => {
    const strong = element.querySelector('strong:last-of-type');
    window.getSelection().setBaseAndExtent(strong.nextSibling, 5, strong.firstChild, 0);
  });
  await page.getByRole('button', { name: 'Comment on selected preview text' }).click();
  await expect(page.locator('.comment-card-quote')).toHaveText('target here');
  await expect(page.locator('.comment-card-anchor-note')).toHaveCount(0);
  await page.locator('.comment-card-input').fill('Formatted selection');
  await page.getByRole('button', { name: 'Post comment' }).click();
  await expect(page.locator('.comment-card-input')).toBeHidden();
  await expect.poll(() => paragraph.evaluate((element) => {
    const strong = element.querySelector('strong:last-of-type');
    const range = document.createRange();
    range.setStart(strong.firstChild, 0);
    range.setEnd(strong.nextSibling, 5);
    const text = range.getBoundingClientRect();
    const marks = [...document.querySelectorAll('.comment-preview-highlight')].map((mark) => mark.getBoundingClientRect());
    return Math.abs(Math.min(...marks.map((mark) => mark.left)) - text.left) < 2
      && Math.abs(Math.max(...marks.map((mark) => mark.right)) - text.right) < 2;
  })).toBe(true);
});

test('formats a newly created paragraph and dismisses the popup when selection collapses', async ({ page }) => {
  const root = await setup(page, 'Start');
  await root.locator('p').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Next');
  await page.keyboard.press('ControlOrMeta+a');
  const popup = root.getByRole('group', { name: 'Selection formatting' });
  const strike = popup.getByRole('button', { name: 'Strikethrough selection' });
  await strike.click();
  await expect(root.locator('s')).toHaveText('Next');
  await strike.click();
  await popup.getByRole('button', { name: 'Inline code selection' }).click();
  await expect(root.locator('code')).toHaveText('Next');
  await page.keyboard.press('ArrowRight');
  await expect(popup).toBeHidden();
  await expect(page.locator('#editorContainer .cm-content')).toContainText('`Next`');
});

test('keeps comments available without formatting when Visual is locked', async ({ page }) => {
  const root = await setup(page, 'Before target after');
  await page.locator('#previewLock').click();
  const paragraph = root.locator('p');
  await selectTarget(page, paragraph);
  await expect(root.locator('.comment-preview-selection-chip')).toBeVisible();
  await expect(page.locator('[data-selection-format]')).toHaveCount(0);
});

test.describe('mobile formatting', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('formats a native touch selection before the first Visual edit', async ({ page }) => {
    const path = 'touch-selection.md';
    await writeVaultFileAndResetCollab(page, { path, content: 'Before target after\n\nNext' });
    await openFile(page, path, { waitFor: 'preview' });
    await waitForCollaborativeEditor(page);
    const root = page.locator('#previewContent');
    const paragraph = root.locator('p').first();
    await expect(paragraph).toHaveText('Before target after');
    const before = await paragraph.boundingBox();
    // Native long-press selections can precede pointerup and end on element boundaries.
    await paragraph.evaluate((element) => {
      element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
      const range = document.createRange();
      range.selectNodeContents(element);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    });
    const header = page.locator('#previewPane > .pane-header');
    const bold = header.getByRole('button', { name: 'Bold selection' });
    await expect(bold).toBeInViewport();
    await expect(root.locator('.selection-actions')).toHaveCount(0);
    expect((await paragraph.boundingBox()).y).toBeCloseTo(before.y, 0);
    await paragraph.dispatchEvent('pointercancel', { pointerType: 'touch' });
    // Simulate WebKit clearing the native selection before the compatibility click.
    await page.evaluate(() => {
      document.addEventListener('touchstart', () => {
        window.getSelection().removeAllRanges();
        document.dispatchEvent(new Event('selectionchange'));
      }, { once: true });
    });
    await bold.tap();
    await expect(paragraph.locator('strong')).toHaveText('Before target after');
    await expect(root.locator('.tiptap')).toBeFocused();
    await expect(bold).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#mobileViewToggle').tap();
    await expect(page.locator('#editorContainer .cm-line').first()).toHaveText('**Before target after**');
  });

  test('formats only the selected word by touch in Visual and Source', async ({ page }) => {
    const path = 'touch-word.md';
    await writeVaultFileAndResetCollab(page, { path, content: 'Before target after' });
    await openFile(page, path, { waitFor: 'preview' });
    const root = page.locator('#previewContent');
    await root.locator('p').tap();
    await expect(root.locator('.tiptap')).toBeFocused();
    await page.evaluate(() => {
      Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: 410 });
      window.visualViewport.dispatchEvent(new Event('resize'));
    });
    await expect(page.locator('html')).toHaveAttribute('data-keyboard-open', '');
    await root.locator('p').evaluate(({ firstChild }) => {
      window.getSelection().setBaseAndExtent(firstChild, 7, firstChild, 13);
    });
    const header = page.locator('#previewPane > .pane-header');
    await header.getByRole('button', { name: 'Italic selection' }).tap();
    await expect(root.locator('em')).toHaveText('target');
    await page.keyboard.press('ArrowRight');
    await expect(header.locator('.selection-actions')).toHaveCount(0);
    await expect(header.getByRole('button', { name: 'Italic', exact: true })).toBeVisible();
    await page.locator('#mobileViewToggle').tap();
    await setEditorSelection(page, 'Before');
    const source = page.locator('#editorContainer');
    await page.locator('#editorPane > .pane-header').getByRole('button', { name: 'Bold selection' }).tap();
    await expect(source.locator('.cm-line')).toHaveText('**Before** _target_ after');
    await page.getByRole('button', { name: 'Comment on selected text' }).tap();
    await expect(page.locator('.comment-card-input')).toBeFocused();
  });

  test('indents and outdents tasks in Visual without losing the caret', async ({ page }) => {
    const path = 'mobile-visual-indent.md';
    await writeVaultFileAndResetCollab(page, { path, content: '- [x] Parent\n- [ ] Child' });
    await openFile(page, path, { waitFor: 'preview' });
    const active = page.locator('#previewContent .tiptap');
    const toolbar = page.locator('#previewFormatting');
    await active.getByText('Child', { exact: true }).tap();
    await expect(active).toBeFocused();
    await page.keyboard.press('End');
    const indent = toolbar.getByRole('button', { name: 'Indent', exact: true });
    await expect(indent).toBeInViewport();
    await indent.tap();
    await expect(active.locator('li li')).toHaveText('Child');
    await expect(active).toBeFocused();
    await page.keyboard.type('!');
    await toolbar.getByRole('button', { name: 'Outdent' }).tap();
    await expect(active.locator('li li')).toHaveCount(0);
    await expect(active).toBeFocused();
    await expect(active.locator('li')).toHaveText(['Parent', 'Child!']);
    await page.keyboard.press('ControlOrMeta+a');
    const popup = page.getByRole('group', { name: 'Selection formatting' });
    await expect(popup).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 320, height: 568 });
    await expect(indent).toBeVisible();
    await expect(popup.getByRole('button', { name: 'Comment on selected preview text' })).toBeInViewport({ ratio: 1 });
    await popup.getByRole('button', { name: 'Bold selection' }).tap();
    await expect(active.locator('strong')).toHaveText('Child!');
    await page.locator('#mobileViewToggle').tap();
    await expect(page.locator('#editorContainer .cm-line')).toHaveText(['- [x] Parent', '- [ ] **Child!**']);
  });

  test('indents a selected list range and preserves code as literal text', async ({ page }) => {
    const path = 'touch-lists.md';
    await writeVaultFileAndResetCollab(page, { path, content: '- Parent\n- One\n- Two\n\n```js\nlet value = 1;\n```' });
    await openFile(page, path, { waitFor: 'preview' });
    const root = page.locator('#previewContent');
    const toolbar = page.locator('#previewFormatting');
    await root.getByText('One', { exact: true }).tap();
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Shift+End');
    await toolbar.getByRole('button', { name: 'Indent', exact: true }).tap();
    await expect(root.locator('li li')).toHaveText(['One', 'Two']);
    await toolbar.getByRole('button', { name: 'Outdent' }).tap();
    await expect(root.locator('li li')).toHaveCount(0);
    await page.keyboard.press('Escape');
    const code = root.locator('pre code');
    await code.tap();
    await toolbar.getByRole('button', { name: 'Indent', exact: true }).tap();
    await expect.poll(() => code.locator('.cm-line').textContent()).toBe('  let value = 1;');
    await toolbar.getByRole('button', { name: 'Outdent' }).tap();
    await expect.poll(() => code.locator('.cm-line').textContent()).toBe('let value = 1;');
    await expect(code.locator('.cm-content')).toBeFocused();
    await expect(toolbar.locator('[data-preview-format]').first()).toBeHidden();
  });
});

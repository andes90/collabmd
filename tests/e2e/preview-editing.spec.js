import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, openFile, replaceEditorContent, stubPlantUmlRender, test, waitForCollaborativeEditor, writeVaultFileAndResetCollab } from './helpers/app-fixture.js';

const path = 'preview-editing.md';
const preview = '# Launch\n\nPlan now\n\n- [ ] Verify\n\n```mermaid\ngraph LR\nA --> B\n```\n\n[[README]] :rocket: ->';

async function setup(page, content = preview) {
  await writeVaultFileAndResetCollab(page, { path, content });
  await openFile(page, path);
  await waitForCollaborativeEditor(page);
  return page.locator('#previewContent');
}

test('edits the original preview block, preserves Markdown and renders source changes', async ({ page, e2eServer }) => {
  const root = await setup(page);
  const paragraph = root.locator('p').first();
  const source = page.locator('#editorContainer .cm-content');
  const active = root.getByRole('textbox', { name: 'Edit preview text' });
  const file = () => readFile(join(e2eServer.vaultDir, path), 'utf8');
  await expect(paragraph).toHaveText('Plan now');
  const height = await paragraph.evaluate((el) => el.getBoundingClientRect().height);
  await paragraph.click();
  await expect(active).toBeFocused();
  expect(await paragraph.evaluate((el) => el.getBoundingClientRect().height)).toBeCloseTo(height, 0);
  await active.press('ControlOrMeta+a');
  await active.press('ControlOrMeta+b');
  await expect(active.locator('p strong')).toHaveText('Plan now');
  await expect(source).toContainText('**Plan now**');
  await expect(root.locator('.mermaid-shell')).toBeVisible();
  await active.press('ControlOrMeta+z');
  await expect(source).not.toContainText('**Plan now**');
  await active.press('ControlOrMeta+Shift+z');
  await expect(source).toContainText('**Plan now**');
  await active.press('Escape');
  await expect(paragraph.locator('strong')).toHaveText('Plan now');
  await expect.poll(file).toBe(preview.replace('Plan now', '**Plan now**'));
  await expect(root.locator('.wiki-link')).toHaveText('README');
  await replaceEditorContent(page, '# From source');
  await expect(root.locator('h1')).toHaveText('From source');
  await root.locator('h1').click();
  await active.press('End');
  await page.keyboard.type(' too');
  await expect(source).toContainText('# From source too');
  await active.press('Escape');
  await expect(root.locator('h1')).toHaveText('From source too');
});

test('supports slash insertion and keyboard editing in Split, respects the Visual editing lock', async ({ page }) => {
  const root = await setup(page, 'Hello');
  await expect(root.locator('p')).toHaveText('Hello');
  await page.locator('#previewContainer').press('Enter');
  const active = root.getByRole('textbox', { name: 'Edit preview text' });
  await expect(active).toBeFocused();
  await active.press('ControlOrMeta+a');
  await active.press('ControlOrMeta+i');
  await expect(active.locator('em')).toHaveText('Hello');
  await active.press('End');
  await active.press('Enter');
  await page.keyboard.type('/mer');
  const option = page.getByRole('option', { name: 'Mermaid' });
  await expect(option).toBeVisible();
  await active.press('Enter');
  await expect(page.locator('#editorContainer .cm-content')).toContainText('```mermaid');
  await expect(root.locator('.mermaid-shell')).toBeVisible();
  await expect(active).toHaveCount(0);
  await page.locator('.view-btn[data-view="preview"]').click();
  await page.getByRole('button', { name: 'Lock visual editing' }).click();
  await root.locator('p').click();
  await expect(active).toHaveCount(0);
});

test('preserves mixed inline syntax and handles concurrent edits without overwriting another block', async ({ page, browser, e2eServer }) => {
  const original = '---\ntitle: Test\n---\n\nPlan -> :rocket: [[README|Guide]]\n\nSecond';
  const root = await setup(page, original);
  const other = await browser.newPage();
  try {
    await openFile(other, path, { userName: 'Sam' });
    await waitForCollaborativeEditor(other);
    const paragraph = root.locator('p').first();
    const active = root.getByRole('textbox', { name: 'Edit preview text' });
    const source = other.locator('#editorContainer .cm-content');
    await expect(paragraph).toHaveText('Plan → 🚀 Guide');
    await paragraph.click({ position: { x: 3, y: 10 } });
    await expect(paragraph).toHaveText('Plan → 🚀 Guide');
    await expect(active.locator('.wiki-link')).toHaveText('Guide');
    await active.press('Home');
    await page.keyboard.insertText('Our ');
    // The peer caret widget inserts the collaborator's name between the two words.
    const sourceText = () => source.evaluate((element) => {
      const copy = element.cloneNode(true);
      copy.querySelectorAll('.cm-ySelectionCaret').forEach((caret) => caret.remove());
      return copy.textContent;
    });
    await expect.poll(sourceText).toContain('Our Plan');
    const otherParagraph = other.locator('#previewContent p').first();
    await expect(otherParagraph).toHaveText('Our Plan → 🚀 Guide');
    await otherParagraph.click({ position: { x: 3, y: 10 } });
    await other.getByRole('textbox', { name: 'Edit preview text' }).press('Home');
    await other.keyboard.insertText('New ');
    await expect(paragraph).toHaveText('New Our Plan → 🚀 Guide');
    await active.press('End');
    await page.keyboard.insertText('!');
    await expect.poll(sourceText).toContain('[[README|Guide]]!');
    await source.click();
    await source.press('ControlOrMeta+End');
    await other.keyboard.insertText(' block');
    await expect(active.locator('p').last()).toHaveText('Second block');
    await expect(active).toBeFocused();
    await active.press('Escape');
    await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8'))
      .toBe(original.replace('Plan', 'New Our Plan').replace('Guide]]', 'Guide]]!') + ' block');
  } finally {
    await other.close();
  }
});

test('opening and leaving the preview without edits preserves original file bytes', async ({ page, e2eServer }) => {
  const original = '## Heading\r\n\r\n__Bold__ and *italic*  \r\nNext line\r\n';
  const root = await setup(page, original);
  await root.locator('p').click();
  await expect(root.locator('[contenteditable=true] strong')).toHaveText('Bold');
  await root.getByRole('textbox', { name: 'Edit preview text' }).press('Escape');
  await expect(root.locator('[contenteditable=true]')).toHaveCount(0);
  await expect(root.locator('p em')).toHaveText('italic');
  expect(await readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe(original);
});

test('formats a selection dragged directly in the preview and toggles it off from the toolbar', async ({ page }) => {
  const root = await setup(page, 'Before target after');
  const paragraph = root.locator('p');
  await expect(paragraph).toHaveText('Before target after');
  await drag(page, await textEdge(paragraph, 'target'), await textEdge(paragraph, 'target', true));
  await page.keyboard.press('ControlOrMeta+b');
  await expect(paragraph.locator('strong')).toHaveText('target');
  const source = page.locator('#editorContainer .cm-content');
  await expect(source).toHaveText('Before **target** after');
  await page.locator('[data-markdown-action="bold"]').click();
  await expect(source).toHaveText('Before target after');
  await expect(root.getByRole('textbox', { name: 'Edit preview text' })).toBeFocused();
});

test('supports a blank document and source shortcuts without completing slashes inside code fences', async ({ page }) => {
  const root = await setup(page, '');
  await expect(root).toHaveAttribute('data-render-phase', 'ready');
  await expect(root).toHaveCSS('cursor', 'text');
  await page.locator('#previewContainer').press('Enter');
  const active = root.getByRole('textbox', { name: 'Edit preview text' });
  await expect(active).toBeFocused();
  await page.keyboard.insertText('First paragraph');
  await active.press('Escape');
  await expect(root.locator('p')).toHaveText('First paragraph');
  const source = page.locator('#editorContainer .cm-content');
  await source.press('ControlOrMeta+a');
  await source.press('ControlOrMeta+b');
  await expect(root.locator('strong')).toHaveText('First paragraph');
  await replaceEditorContent(page, '```\n');
  await page.keyboard.type('/mer');
  await expect(root.locator('pre')).toContainText('/mer');
  await expect(page.getByRole('option', { name: 'Mermaid' })).toHaveCount(0);
});

test('keeps list markers, checkboxes, and surrounding blocks intact', async ({ page, e2eServer }) => {
  const root = await setup(page, '3. First\n4. Second\n\n- [ ] Check\n\nLast');
  await root.locator('ol li').last().click();
  const active = root.getByRole('textbox', { name: 'Edit preview text' });
  await expect(active.locator('ol li').last()).toHaveText('Second');
  await active.press('ControlOrMeta+a');
  await page.keyboard.insertText('Updated');
  await active.press('Escape');
  await expect(root.locator('ol li').last()).toHaveText('Updated');
  await root.getByRole('checkbox', { name: 'Check' }).click();
  await expect(root.getByRole('checkbox', { name: 'Check' })).toBeChecked();
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8'))
    .toBe('3. First\n4. Updated\n\n- [x] Check\n\nLast');
});

async function textEdge(block, word, end = false) {
  return block.evaluate((element, { word, end }) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.data.indexOf(word);
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + word.length);
      const rect = range.getBoundingClientRect();
      return [end ? rect.right - 0.1 : rect.left + 0.1, rect.y + rect.height / 2];
    }
    throw new Error('Text missing from preview');
  }, { word, end });
}

async function drag(page, start, end) {
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(...end, { steps: 8 });
  await page.mouse.up();
}

const selected = (page) => page.evaluate(() => window.getSelection().toString());

test('preserves backward selection and formats across bullets without reusing an old source selection', async ({ page, e2eServer }) => {
  const root = await setup(page, '- Read Kotlin\n- Correct amounts\n\nOld target');
  const first = root.locator('li').first();
  const second = root.locator('li').last();
  await root.locator('p').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Escape');
  await drag(page, await textEdge(first, 'Kotlin', true), await textEdge(first, 'Kotlin'));
  await page.keyboard.press('Shift+ArrowLeft');
  expect(await selected(page)).toBe(' Kotlin');
  await page.keyboard.press('Escape');
  await drag(page, await textEdge(first, 'Kotlin'), await textEdge(second, 'Correct', true));
  await page.locator('[data-markdown-action="bold"]').click();
  await expect(first.locator('strong')).toHaveText('Kotlin');
  await expect(second.locator('strong')).toHaveText('Correct');
  await page.keyboard.press('Escape');
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8'))
    .toBe('- Read **Kotlin**\n- **Correct** amounts\n\nOld target');
});

test('navigates between bullets, switches immediately after typing and restores the selection on undo', async ({ page }) => {
  const root = await setup(page, '- Alpha\n- Bravo\n- Charlie');
  const items = root.locator('li');
  await items.first().click();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  expect(await selected(page)).toContain('Bravo');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await expect(items.nth(1)).toHaveText('Bravo!');
  await items.last().click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('Updated');
  await expect(items.last()).toHaveText('Updated');
  await page.keyboard.press('ControlOrMeta+z');
  expect(await selected(page)).toBe('Charlie');
  await expect(items.nth(1)).toHaveText('Bravo!');
});

test('maps soft breaks, inline code and formatted text to the exact Markdown characters', async ({ page, e2eServer }) => {
  const root = await setup(page, 'First line\nsecond line\n\nBefore **bold** after\n\n- `BigDecimal` value\n- **Core** test');
  const paragraph = root.locator('p').first();
  await expect(paragraph).toContainText('second');
  await drag(page, await textEdge(paragraph, 'second'), await textEdge(paragraph, 'second', true));
  await page.keyboard.insertText('changed');
  const bold = root.locator('strong').first();
  await drag(page, await textEdge(bold, 'bold'), await textEdge(bold, 'bold', true));
  await page.keyboard.type('EDIT', { delay: 25 });
  await root.locator('li').first().click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Delete');
  await root.locator('li').last().click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Delete');
  await page.keyboard.press('Escape');
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8'))
    .toBe('First line\nchanged line\n\nBefore **EDIT** after\n\n- `igDecimal` value\n- **ore** test');
});

test('continues lists, exits an empty item and keeps closing hashes on the heading', async ({ page, e2eServer }) => {
  const root = await setup(page, '## Heading ##\n\n1. First\n\n2. Second');
  await root.locator('h2').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Paragraph');
  await root.locator('li p').last().click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Third');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('After');
  await page.keyboard.press('Escape');
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8'))
    .toBe('## Heading ##\n\nParagraph\n\n1. First\n\n2. Second\n3. Third\n\nAfter');
});

test('never replaces a code fence spanned by the selection', async ({ page, e2eServer }) => {
  const original = 'Alpha\n\n```js\nconst value = 1;\n```\n\nBeta';
  const root = await setup(page, original);
  const paragraphs = root.locator('p');
  await paragraphs.first().click();
  await drag(page, await textEdge(paragraphs.first(), 'Alpha'), await textEdge(paragraphs.last(), 'Beta', true));
  expect(await selected(page)).toContain('Beta');
  await page.keyboard.insertText('overwrite');
  await page.locator('[data-markdown-action="bold"]').click();
  await page.keyboard.press('Escape');
  await expect(root.locator('strong')).toHaveCount(0);
  await expect(root.locator('pre')).toContainText('const value = 1;');
  await expect(page.locator('#editorContainer .cm-content')).not.toContainText('overwrite');
  expect(await readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe(original);
});

test('activates a bare bullet, toggles selected code and accepts a slash command from a new item', async ({ page }) => {
  const root = await setup(page, '- Use `BigDecimal` here\n-');
  const active = root.getByRole('textbox', { name: 'Edit preview text' });
  const item = root.locator('li').last();
  await item.click();
  await expect(active).toBeFocused();
  await page.keyboard.type('Next');
  const code = root.locator('code');
  await drag(page, await textEdge(code, 'BigDecimal'), await textEdge(code, 'BigDecimal', true));
  await page.keyboard.press('ControlOrMeta+e');
  await expect(code).toHaveCount(0);
  await item.click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/mer');
  await expect(page.getByRole('option', { name: 'Mermaid' })).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect(root.locator('.mermaid-shell')).toBeVisible();
  await expect(root.locator('li')).toHaveText(['Use BigDecimal here', 'Next']);
});

test('uses native Tiptap list editing and keeps preview focus through structural undo and redo', async ({ page, e2eServer }) => {
  const root = await setup(page, 'Plan');
  await root.locator('p').click();
  const active = root.getByRole('textbox', { name: 'Edit preview text' });
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/bull');
  await page.getByRole('option', { name: 'Bullet list' }).click();
  await expect(active.locator('ul li')).toHaveCount(1);
  await page.keyboard.type('One');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Two');
  await page.keyboard.press('Tab');
  await expect(active.locator('li li')).toHaveText('Two');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(active).toBeFocused();
  await expect(active.locator('li li')).toHaveCount(0);
  await expect(active.locator('li')).toHaveText(['One', 'Two']);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(active.locator('li li')).toHaveText('Two');
  await page.keyboard.press('Escape');
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe('Plan\n\n- One\n  - Two');
});

test('keeps the active text node stable while typing and preserves adjacent rendered content', async ({ page, e2eServer }) => {
  const original = '---\ntitle: Exact\n---\n\n# Title\n\n__Keep__ :rocket: [[README|Guide]]\n\n- Parent\n  - Child\n\n```mermaid\ngraph LR\nA --> B\n```';
  const root = await setup(page, original);
  const before = await root.locator('li').last().boundingBox();
  await root.locator('li').last().click();
  const active = root.getByRole('textbox', { name: 'Edit preview text' });
  await expect(active).toBeFocused();
  const item = active.locator('li').last();
  const after = await item.boundingBox();
  expect(after.y).toBeCloseTo(before.y, 0);
  expect(after.height).toBeCloseTo(before.height, 0);
  await page.keyboard.press('End');
  const text = await item.evaluateHandle((li) => li.querySelector('p').firstChild);
  await page.keyboard.type(' grew quickly');
  expect(await text.evaluate((node) => node.isConnected && node.textContent)).toBe('Child grew quickly');
  await expect(active.locator('.mermaid-shell')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe(original.replace('Child', 'Child grew quickly'));
});

test('pastes formatted content and applies a heading command without leaving the preview', async ({ page, e2eServer }) => {
  const root = await setup(page, 'Start');
  await root.locator('p').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/heading2');
  const active = root.getByRole('textbox', { name: 'Edit preview text' });
  await page.keyboard.press('Backspace');
  await page.getByRole('option', { name: 'Heading 2' }).click();
  await page.keyboard.type('Next');
  await expect(active.locator('h2')).toHaveText('Next');
  await page.keyboard.press('Enter');
  await active.evaluate((host) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/html', '<p><strong>Bold</strong> and <em>italic</em></p>');
    clipboardData.setData('text/plain', 'Bold and italic');
    // Firefox ignores the clipboardData constructor option for synthetic paste.
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: clipboardData });
    host.dispatchEvent(event);
  });
  await expect(active.locator('strong')).toHaveText('Bold');
  await expect(active.locator('em')).toHaveText('italic');
  await page.keyboard.press('Escape');
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe('Start\n\n## Next\n\n**Bold** and _italic_');
});

test('preserves invisible reference definitions between editable paragraphs', async ({ page, e2eServer }) => {
  const original = 'Alpha\n\n[manual]: https://example.com/docs\n\nBeta';
  const root = await setup(page, original);
  const paragraphs = root.locator('p');
  await paragraphs.first().click();
  await drag(page, await textEdge(paragraphs.first(), 'Alpha'), await textEdge(paragraphs.last(), 'Beta', true));
  expect(await selected(page)).toContain('Beta');
  await page.keyboard.insertText('overwrite');
  await expect(paragraphs).toHaveText(['Alpha', 'Beta']);
  await paragraphs.last().click();
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await page.keyboard.press('Escape');
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe(original + '!');
});

test('starts new visitors in Visual, formats in place and remembers the selected mode', async ({ browser, e2eServer }) => {
  const page = await browser.newPage();
  const original = 'Plan now\n\n- [ ] Verify';
  await writeVaultFileAndResetCollab(page, { path, content: original });
  await page.goto('/#file=' + path);
  await page.locator('#displayNameCancel').click();
  await waitForCollaborativeEditor(page);
  const root = page.locator('#previewContent');
  const layout = page.locator('#editorLayout');
  const active = root.getByRole('textbox', { name: 'Edit preview text' });
  await expect(layout).toHaveAttribute('data-view', 'preview');
  await expect(page.locator('#editorPane')).toBeHidden();
  await expect(page.locator('#previewFormatting')).toBeHidden();
  await root.locator('p').click();
  await expect(active).toBeFocused();
  await active.press('ControlOrMeta+a');
  await page.getByRole('button', { name: 'Bold', exact: true }).click();
  await expect(active.locator('p strong')).toHaveText('Plan now');
  await page.getByRole('button', { name: 'Lock visual editing', exact: true }).click();
  await expect(root.locator('p strong')).toHaveText('Plan now');
  await expect(root.getByRole('checkbox')).toBeDisabled();
  await root.getByText('Verify').click();
  await root.locator('p').click();
  await page.locator('#previewContainer').press('Enter');
  await expect(active).toHaveCount(0);
  await page.getByRole('button', { name: 'Unlock visual editing' }).click();
  await expect(root.getByRole('checkbox')).toBeEnabled();
  await root.locator('p').click();
  await expect(active).toBeFocused();
  await page.locator('.view-btn[data-view="editor"]').click();
  await expect(page.locator('#editorContainer .cm-content')).toContainText('**Plan now**');
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe('**Plan now**\n\n- [ ] Verify');
  await page.reload();
  await expect(layout).toHaveAttribute('data-view', 'editor');
  await expect(page.locator('#editorContainer .cm-content')).toContainText('**Plan now**');
  await page.close();
});

test('keeps all Visual heading levels distinct from body text while reading and editing', async ({ page }) => {
  const root = await setup(page, '# Title\n\n## Section\n\n### Topic\n\n#### Details\n\n##### Notes\n\n###### Sources\n\nBody');
  await page.locator('.view-btn[data-view="preview"]').click();
  const typography = () => root.locator('h1, h2, h3, h4, h5, h6, p').evaluateAll((blocks) => blocks.map((block) => {
    const style = getComputedStyle(block);
    return { size: parseFloat(style.fontSize), weight: Number(style.fontWeight), color: style.color };
  }));
  for (const width of [1360, 390]) {
    await page.setViewportSize({ width, height: 850 });
    await expect(root.locator('h6')).toHaveText('Sources');
    await expect(root.locator('h3')).toHaveCSS('cursor', 'text');
    const styles = await typography();
    expect(styles).toHaveLength(7);
    const body = styles.at(-1);
    for (const [i, heading] of styles.slice(0, -1).entries()) {
      expect(heading.size).toBeGreaterThan(styles[i + 1].size);
      expect(heading.weight).toBeGreaterThan(body.weight);
      expect(heading.color).toBe(body.color);
    }
    await root.locator('h3').click();
    await expect(root.locator('.tiptap')).toBeFocused();
    await expect(root.locator('.tiptap h3')).toHaveAttribute('id', 'topic');
    expect(await typography()).toEqual(styles);
    await page.keyboard.press('Escape');
  }
});

test('keeps smart punctuation in the editor without rewriting the underlying quotes', async ({ page, e2eServer }) => {
  const original = 'Intro\n\n*This is "CollabMD\'s" text.*';
  const root = await setup(page, original);
  const italic = root.locator('em');
  await expect(italic).toHaveText('This is “CollabMD’s” text.');
  await root.locator('p').first().click();
  await expect(root.locator('.tiptap em')).toHaveText('This is “CollabMD’s” text.');
  await page.keyboard.press('Home');
  await page.keyboard.type('X');
  await page.keyboard.press('Escape');
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe('X' + original);
});

test.describe('touch editing', () => {
  test.use({ viewport: { width: 360, height: 780 }, hasTouch: true });

  for (const index of [2, 12]) {
    test(`keeps Visual line ${index} visible when the keyboard opens and Safari scrolls`, async ({ page }) => {
      const content = Array.from({ length: 50 }, (_, i) => 'Editable line ' + i).join('\n\n');
      await writeVaultFileAndResetCollab(page, { path, content });
      await openFile(page, path, { waitFor: 'preview' });
      await waitForCollaborativeEditor(page);
      const pane = page.locator('#previewContainer');
      const line = page.locator('#previewContent p').nth(index);
      await expect(line).toHaveText('Editable line ' + index);
      await expect(line).toBeInViewport({ ratio: 1 });
      const before = await line.boundingBox();
      await line.tap();
      await expect(page.locator('#previewContent .tiptap')).toBeFocused();
      await pane.evaluate((el) => {
        // Safari may pan to the middle of the contenteditable before resizing.
        el.scrollTop = 1100;
        Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: 410 });
        window.visualViewport.dispatchEvent(new Event('resize'));
      });
      await expect(page.locator('html')).toHaveAttribute('data-keyboard-open', '');
      await expect(line).toBeInViewport({ ratio: 1 });
      const after = await line.boundingBox();
      if (index === 2) expect(after.y).toBeCloseTo(before.y, 0);
      else expect(after.y + after.height).toBeLessThan(410);
      await page.keyboard.insertText('X');
      await expect(line).toContainText('X');
      await pane.evaluate((el) => { el.scrollTop = 1100; });
      await expect(line).not.toBeInViewport();
    });
  }

  test('keeps Visual focus targets at 16px without resizing the rendered text', async ({ page }) => {
    await writeVaultFileAndResetCollab(page, { path, content: '# Heading\n\nTap here\n\n~~~js\nlet a = 1;\n~~~\n\n> Quote' });
    await openFile(page, path, { waitFor: 'preview' });
    await waitForCollaborativeEditor(page);
    const root = page.locator('#previewContent');
    const sizes = () => root.locator('h1, p, pre code').evaluateAll((items) => items.map((item) => getComputedStyle(item).fontSize));
    await expect(root.locator('h1')).toHaveText('Heading');
    const before = await sizes();
    const codeSize = await root.locator('pre code').evaluate((item) => getComputedStyle(item).fontSize);
    const targets = [
      [root.locator('p').first(), 'Edit preview text'],
      [root.locator('pre code'), 'Edit code'],
      [root.getByRole('button', { name: 'Edit block Markdown' }), 'Edit block Markdown'],
    ];
    const fontSizes = [];
    for (const [target, name] of targets) {
      await target.tap();
      const editor = root.getByRole('textbox', { name });
      await expect(editor).toBeFocused();
      fontSizes.push(await editor.evaluate((item) => getComputedStyle(item).fontSize));
      if (name === 'Edit preview text') expect(await sizes()).toEqual(before);
      if (name === 'Edit code') await expect(editor.locator('.cm-line')).toHaveCSS('font-size', codeSize);
      await editor.press('Escape');
    }
    expect(fontSizes).toEqual(['16px', '16px', '16px']);
  });

  test('edits and formats in Visual on mobile before switching to Source', async ({ page }) => {
    await writeVaultFileAndResetCollab(page, { path, content: 'Touch edit' });
    await openFile(page, path, { waitFor: 'preview' });
    await waitForCollaborativeEditor(page);
    const root = page.locator('#previewContent');
    await root.locator('p').tap();
    const active = root.getByRole('textbox', { name: 'Edit preview text' });
    await expect(active).toBeFocused();
    await active.press('ControlOrMeta+a');
    await page.locator('#previewPane > .pane-header').getByRole('button', { name: 'Italic selection' }).tap();
    await expect(active.locator('em')).toHaveText('Touch edit');
    await expect(page.locator('#previewLock')).toBeInViewport();
    await page.getByRole('button', { name: 'Show source view' }).tap();
    await expect(page.locator('#editorContainer .cm-content')).toContainText('_Touch edit_');
  });
});

test('edits task labels and toggles checkboxes without losing focus, selection or source spelling', async ({ page, e2eServer }) => {
  const original = '* [X] Pack bags\n* [ ] Call Sam\n  * [x] Confirm\n* Ordinary';
  const root = await setup(page, original);
  await page.locator('.view-btn[data-view="preview"]').click();
  const active = root.getByRole('textbox', { name: 'Edit preview text' });
  const pack = root.getByRole('checkbox', { name: 'Pack bags' });
  await root.getByText('Pack bags', { exact: true }).click();
  await expect(active).toBeFocused();
  await expect(pack).toBeChecked();
  const call = root.getByRole('checkbox', { name: 'Call Sam' });
  const nextCheckbox = await call.elementHandle();
  await page.keyboard.press('End');
  await page.keyboard.type(' now');
  await expect(root.getByRole('checkbox', { name: 'Pack bags now' })).toBeChecked();
  expect(await nextCheckbox.evaluate((node) => node.isConnected)).toBe(true);
  await call.click();
  await expect(call).toBeChecked();
  await expect(active).toBeFocused();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(call).not.toBeChecked();
  await expect(active).toContainText('Pack bags now');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(call).toBeChecked();
  await page.keyboard.type('!');
  await expect(active.locator('li').first()).toHaveText('Pack bags now!');
  await active.getByText('Confirm', { exact: true }).click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+b');
  await expect(active.locator('li li strong')).toHaveText('Confirm');
  await page.keyboard.press('Escape');
  await expect(root.getByRole('checkbox')).toHaveCount(3);
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe(
    '* [X] Pack bags now!\n* [x] Call Sam\n  * [x] **Confirm**\n* Ordinary',
  );
});

test('continues a checked task as unchecked, indents, outdents and exits on an empty line', async ({ page, e2eServer }) => {
  const root = await setup(page, '- [x] First');
  await root.getByText('First', { exact: true }).click();
  const active = root.locator('.tiptap');
  await expect(active).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Second');
  await expect(active.getByRole('checkbox', { name: 'Second' })).not.toBeChecked();
  await page.keyboard.press('Tab');
  await expect(active.locator('li li')).toHaveText('Second');
  await page.keyboard.press('Shift+Tab');
  await expect(active.locator('li li')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Done');
  await expect(active.getByRole('checkbox')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe('- [x] First\n- [ ] Second\n\nDone');
});

test('creates a task with slash and keeps the caret ready for typing', async ({ page, e2eServer }) => {
  const root = await setup(page, 'Plan');
  await page.locator('.view-btn[data-view="preview"]').click();
  await root.locator('p').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/task');
  await page.getByRole('option', { name: 'Task list' }).click();
  await expect(root.locator('.tiptap')).toBeFocused();
  await page.keyboard.type('Follow up');
  await expect(root.getByRole('checkbox', { name: 'Follow up' })).not.toBeChecked();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect(root.getByRole('checkbox')).toHaveCount(2);
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe('Plan\n\n- [ ] Follow up\n- [ ] ');
});

test('keeps typing in a loose task when another user checks it', async ({ page, browser, e2eServer }) => {
  const root = await setup(page, '1. [ ] Review\n\n2. [X] Share');
  const peer = await browser.newPage();
  try {
    await openFile(peer, path, { userName: 'Sam' });
    await waitForCollaborativeEditor(peer);
    await page.locator('.view-btn[data-view="preview"]').click();
    await root.getByText('Review', { exact: true }).click();
    const active = root.locator('.tiptap');
    await expect(active).toBeFocused();
    await page.keyboard.press('End');
    await peer.locator('#previewContent').getByRole('checkbox', { name: 'Review' }).click();
    await expect(active.getByRole('checkbox', { name: 'Review' })).toBeChecked();
    await expect(active).toBeFocused();
    await page.keyboard.type(' document');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(active.getByRole('checkbox', { name: 'Review document' })).not.toBeChecked();
    await page.keyboard.press('Escape');
    await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe('1. [ ] Review document\n\n2. [X] Share');
  } finally {
    await peer.close();
  }
});

test('selects task text across rows and moves through labels without selecting the checkboxes', async ({ page, e2eServer }) => {
  const root = await setup(page, '- [ ] Pack bags\n- [x] Book train');
  await page.locator('.view-btn[data-view="preview"]').click();
  const labels = root.locator('.task-list-label');
  await drag(page, await textEdge(labels.first(), 'bags'), await textEdge(labels.last(), 'Book', true));
  const active = root.locator('.tiptap');
  await expect(active).toBeFocused();
  await page.keyboard.press('ControlOrMeta+b');
  await expect(active.locator('strong')).toHaveText(['bags', 'Book']);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('!');
  await expect(active.locator('li').first()).toHaveText('Pack bags!');
  await page.keyboard.press('Escape');
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe('- [ ] Pack **bags!**\n- [x] **Book** train');
});

test('shows slash commands only in the pane typing them and cancels pending suggestions on blur', async ({ page }) => {
  const root = await setup(page, 'Intro');
  const source = page.locator('#editorContainer .cm-content');
  const sourceMenu = page.locator('#sourceCommands');
  const visualMenu = page.locator('#previewCommands');
  await root.locator('p').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/');
  await expect(visualMenu).toBeVisible();
  await expect(source).toContainText('/');
  await expect(page.getByRole('listbox')).toHaveCount(1);
  await expect(page.locator('#editorContainer .cm-tooltip-autocomplete')).toHaveCount(0);
  await expect(sourceMenu).toHaveCount(0);
  await expect(visualMenu.getByRole('option', { name: 'Heading 1' })).toBeVisible();

  await source.click();
  await expect(visualMenu).toHaveCount(0);
  await source.press('ControlOrMeta+End');
  await source.press('Backspace');
  await page.keyboard.type('/');
  await expect(sourceMenu).toBeVisible();
  await expect(visualMenu).toHaveCount(0);
  await page.keyboard.type('mer');
  await expect(sourceMenu.getByRole('option', { name: 'Mermaid' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sourceMenu).toHaveCount(0);

  await source.press('ControlOrMeta+a');
  await page.keyboard.type('/');
  await page.locator('#previewContainer').focus();
  await expect(root.locator('p')).toHaveText(['/']);
  await page.waitForTimeout(250);
  await expect(sourceMenu).toHaveCount(0);
  await expect(visualMenu).toHaveCount(0);
});

test('shows the text cursor before clicking editable Visual and Split blocks, keeping controls distinct', async ({ page }) => {
  const root = await setup(page, '# Title\n\nEdit **here** or [[README]].\n\n- [ ] Task\n\nA | B\n--- | ---\nOne | Two\n\n~~~js\nconst x = 1;\n~~~\n\n> Quote\n\n> > Nested');
  const text = root.locator('p strong');
  await text.hover();
  await expect(text).toHaveCSS('cursor', 'text');
  await page.locator('.view-btn[data-view="preview"]').click();
  for (const selector of ['h1', 'p strong', '.task-list-label', 'td', 'pre > code']) {
    const target = root.locator(selector).first();
    await target.hover();
    await expect(target).toHaveCSS('cursor', 'text');
  }
  for (const selector of ['.wiki-link', 'input[type="checkbox"]', '.preview-heading-fold-button', '.preview-code-copy-button']) {
    await expect(root.locator(selector).first()).toHaveCSS('cursor', 'pointer');
  }
  await expect(root.getByText('Quote', { exact: true })).toHaveCSS('cursor', 'text');
  await expect(root.getByText('Nested', { exact: true })).not.toHaveCSS('cursor', 'text');
  await expect(root.locator('.tiptap')).toHaveAttribute('contenteditable', 'false');
  await page.locator('#previewLock').click();
  await expect(text).not.toHaveCSS('cursor', 'text');
  await page.locator('#previewLock').click();
  await expect(text).toHaveCSS('cursor', 'text');
  await text.click();
  await expect(root.locator('.tiptap')).toBeFocused();
});

async function insertVisualBlock(page, label) {
  const root = await setup(page, 'Intro');
  await page.locator('.view-btn[data-view="preview"]').click();
  await root.locator('p').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/');
  await page.getByRole('option', { name: label, exact: true }).click();
  await expect(page.getByRole('listbox', { name: 'Insert block' })).toHaveCount(0);
  return root;
}

for (const [label, selector, prefix] of [
  ['Heading 1', 'h1', '# '],
  ['Heading 2', 'h2', '## '],
  ['Heading 3', 'h3', '### '],
  ['Bullet list', 'ul > li', '- '],
  ['Numbered list', 'ol > li', '1. '],
  ['Task list', 'li.task-list-item', '- [ ] '],
  ['Quote', 'blockquote p', '> '],
]) {
  test('Visual slash command renders ' + label + ' immediately and saves Markdown', async ({ page, e2eServer }) => {
    const root = await insertVisualBlock(page, label);
    await expect(root.locator('.tiptap')).toBeFocused();
    const block = root.locator(selector);
    await expect(block).toBeVisible();
    await page.keyboard.type('Sample');
    await expect(block).toHaveText('Sample');
    await page.keyboard.press('Escape');
    await expect(root.locator('.tiptap')).toHaveAttribute('contenteditable', 'false');
    await expect(block).toHaveText('Sample');
    await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe('Intro\n\n' + prefix + 'Sample');
  });
}

test('reopens a Visual quote, edits it inline and returns to regular prose on Enter', async ({ page, e2eServer }) => {
  const root = await setup(page, 'Before\n\n> **First**\n\nAfter');
  await root.locator('blockquote strong').click();
  await expect(root.locator('.tiptap')).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('Second');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Outside');
  await expect(root.locator('blockquote p')).toHaveText('FirstSecond');
  await expect(root.locator('blockquote + p')).toHaveText('Outside');
  await page.keyboard.press('Escape');
  await expect(root.locator('blockquote strong')).toHaveText(['First', 'Second']);
  await expect(root.locator('blockquote br')).toHaveCount(1);
  await root.locator('blockquote strong').last().click();
  await expect(root.locator('.tiptap')).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.type('Start ');
  await page.keyboard.press('Escape');
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8'))
    .toBe('Before\n\n> **Start First**  \n> **Second**\n\nOutside\n\nAfter');
});

for (const [label, selector, content] of [
  ['Code block', 'pre > code', '\nreturn 42;'],
  ['Mermaid', '.mermaid-frame svg', 'mermaid\ngraph TD\n  A --> B'],
  ['PlantUML', '.plantuml-frame svg', 'plantuml\n@startuml\nAlice -> Bob: Hello\n@enduml'],
]) {
  test('Visual slash command renders ' + label + ' immediately and saves the fence', async ({ page, e2eServer }) => {
    if (label === 'PlantUML') await stubPlantUmlRender(page);
    const root = await insertVisualBlock(page, label);
    await expect(root.locator(selector).first()).toBeVisible();
    if (label === 'Code block') {
      await expect(root.getByRole('textbox', { name: 'Edit code' })).toBeFocused();
      await page.keyboard.type('return 42;');
      await page.keyboard.press('Escape');
      await expect(root.locator(selector)).toHaveText('return 42;');
    }
    await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe('Intro\n\n```' + content + '\n```');
  });
}

test('Visual slash command renders the selected Wiki-link and saves its target', async ({ page, e2eServer }) => {
  const root = await insertVisualBlock(page, 'Wiki-link');
  await page.keyboard.type('readme');
  await page.getByRole('option', { name: 'README.md', exact: true }).click();
  await expect(root.locator('.wiki-link')).toHaveText('README.md');
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe('Intro\n\n[[README.md]]');
});

for (const pane of ['Source', 'Visual']) {
  test(pane + ' /embed opens the file picker and saves a rendered embed', async ({ page, e2eServer }) => {
    const root = await setup(page, 'Intro');
    const source = page.locator('#editorContainer .cm-content');
    const visual = pane === 'Visual';
    await (visual ? root.locator('p') : source).click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/embed');
    const command = page.getByRole('option', { name: 'Embed file' });
    await expect(command.locator('code')).toHaveText('![[ ]]');
    if (visual) await command.click();
    else await page.keyboard.press('Enter');
    const picker = page.getByRole('listbox');
    await expect(picker).toHaveCount(1);
    await expect(picker.getByRole('option').filter({ hasText: 'sample-excalidraw.excalidraw' })).toBeVisible();
    await expect(picker.getByRole('option').filter({ hasText: 'README.md' })).toHaveCount(0);
    const editor = visual ? root.locator('.tiptap') : source;
    await expect(editor).toBeFocused();
    await page.keyboard.type('sample-mermaid');
    await expect(picker.getByRole('option')).toHaveCount(1);
    const file = picker.getByRole('option').filter({ hasText: 'sample-mermaid.mmd' });
    await expect(file).toBeVisible();
    if (visual) await page.keyboard.press('Enter');
    else await file.click();
    await expect(picker).toHaveCount(0);
    await expect(editor).toBeFocused();
    await expect(root.locator('.mermaid-frame svg')).toBeVisible();
    await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8'))
      .toBe('Intro' + (visual ? '\n\n' : '\n') + '![[sample-mermaid.mmd]]');
  });

  test(pane + ' slash menu explains commands, filters by purpose and keeps one active choice', async ({ page }) => {
    const root = await setup(page, 'Intro');
    const source = page.locator('#editorContainer .cm-content');
    const visual = pane === 'Visual';
    await (visual ? root.locator('p') : source).click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/');
    const menu = page.getByRole('listbox', { name: 'Insert block' });
    const options = menu.getByRole('option');
    const picked = menu.getByRole('option', { selected: true });
    await expect(options).toHaveCount(12);
    await expect(picked).toHaveAccessibleName('Heading 1');
    await expect(picked).toHaveAccessibleDescription('Give the page a title');
    await expect(picked.locator('code')).toHaveText('#');
    const editor = visual ? root.locator('.tiptap') : source;
    await expect(editor).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(picked).toHaveAccessibleName('PlantUML');
    await expect(picked).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('ArrowDown');
    await expect(picked).toHaveAccessibleName('Heading 1');
    await expect(picked).toBeInViewport({ ratio: 1 });
    await menu.getByRole('option', { name: 'Numbered list' }).hover();
    await expect(picked).toHaveAccessibleName('Numbered list');
    await page.keyboard.press('ArrowDown');
    await expect(picked).toHaveAccessibleName('Task list');
    await expect(editor).toHaveAttribute('aria-activedescendant', await picked.getAttribute('id'));
    await expect(picked.locator('code')).toHaveText('- [ ]');
    await page.keyboard.type('diagram');
    await expect(options).toHaveCount(2);
    await expect(picked).toHaveAccessibleName('Mermaid');
    await page.keyboard.press('ArrowUp');
    await expect(picked).toHaveAccessibleName('PlantUML');
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(editor).toBeFocused();
    await expect(source).toContainText('/diagram');
    await editor.press('ControlOrMeta+a');
    await page.keyboard.type('/todo');
    await expect(options).toHaveCount(1);
    await expect(picked).toHaveAccessibleName('Task list');
    await page.keyboard.press(visual ? 'Enter' : 'Tab');
    await page.keyboard.type('Review notes');
    await expect(source).toContainText('- [ ] Review notes');
    await expect(root.getByRole('checkbox', { name: 'Review notes' })).toBeVisible();
    await expect(menu).toHaveCount(0);
  });
}

test.describe('slash menu on a small touch screen', () => {
  test.use({ viewport: { width: 320, height: 530 }, hasTouch: true });

  test('keeps filtered slash commands within the viewport and accepts a tap', async ({ page }) => {
    await writeVaultFileAndResetCollab(page, { path, content: 'First\n\nSecond\n\nThird\n\nLast' });
    await openFile(page, path, { waitFor: 'preview' });
    await waitForCollaborativeEditor(page);
    const root = page.locator('#previewContent');
    await root.locator('p').last().tap();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/');
    const menu = page.locator('.slash-menu');
    await expect(menu).toBeInViewport({ ratio: 1 });
    await page.keyboard.type('h2');
    const choice = menu.getByRole('option', { name: 'Heading 2' });
    await expect(choice).toBeInViewport({ ratio: 1 });
    await choice.tap();
    await page.keyboard.type('Decisions');
    await expect(root.locator('h2')).toHaveText('Decisions');
    await expect(menu).toHaveCount(0);
  });
});

test('Visual wiki-link suggestions filter by note and insert a rendered link without leaving the paragraph', async ({ page, e2eServer }) => {
  const root = await setup(page, 'See also');
  await page.locator('.view-btn[data-view="preview"]').click();
  await root.locator('p').click();
  const editor = root.locator('.tiptap');
  const menu = page.getByRole('listbox', { name: 'Link to note' });
  await editor.press('End');
  await page.keyboard.type(' [[');
  await expect(menu).toBeVisible();
  await page.keyboard.type('clbmd');
  const picked = menu.getByRole('option', { selected: true });
  await expect(picked).toHaveAccessibleName('collabmd.md');
  await expect(picked).toHaveAccessibleDescription('projects');
  await editor.press('Enter');
  await expect(editor).toBeFocused();
  await expect(menu).toHaveCount(0);
  await expect(editor.locator('a.wiki-link')).toHaveAttribute('data-wiki-target', 'projects/collabmd.md');
  await page.keyboard.type(' and [[readme');
  await menu.getByRole('option', { name: 'README.md', exact: true }).click();
  await expect(editor).toBeFocused();
  await page.keyboard.type('!');
  await expect(editor.locator('p')).toHaveText('See also projects/collabmd.md and README.md!');
  await editor.press('Escape');
  await expect(root.locator('a.wiki-link')).toHaveCount(2);
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe('See also [[projects/collabmd.md]] and [[README.md]]!');
});

test('Split keeps wiki-link suggestions in Visual, supports /wiki and dismisses without losing text', async ({ page }) => {
  const root = await setup(page, 'Intro');
  const source = page.locator('#editorContainer .cm-content');
  await root.locator('p').click();
  const editor = root.locator('.tiptap');
  await editor.press('End');
  await editor.press('Enter');
  await page.keyboard.type('/wiki');
  await editor.press('Enter');
  const menu = page.getByRole('listbox', { name: 'Link to note' });
  await expect(menu).toBeVisible();
  await expect(editor).toBeFocused();
  await page.keyboard.type('read');
  await expect(page.locator('#editorContainer .cm-tooltip-autocomplete')).toHaveCount(0);
  await editor.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expect(source).toContainText('[[read');
  await page.keyboard.type('me');
  await editor.press('Tab');
  await expect(source).toContainText('[[README.md]]');
  await editor.press('ControlOrMeta+z');
  await expect(source).toContainText('[[readme');
  await editor.press('ControlOrMeta+Shift+z');
  await expect(editor.locator('.wiki-link')).toHaveText('README.md');
});

test('Visual wiki-link suggestions consume existing closing brackets and leave table navigation intact', async ({ page }) => {
  const root = await setup(page, 'Left | Right\n--- | ---\nSee | Next');
  const source = page.locator('#editorContainer .cm-content');
  await root.locator('td').first().click();
  const editor = root.locator('.tiptap');
  await editor.press('End');
  await page.keyboard.type(' ]] now');
  for (let i = 0; i < 6; i++) await editor.press('ArrowLeft');
  await page.keyboard.type('[[readme');
  await expect(page.getByRole('listbox', { name: 'Link to note' })).toBeVisible();
  await editor.press('Tab');
  await expect(editor.locator('td').first()).toHaveText('See README.md now');
  await editor.press('Tab');
  await editor.press('End');
  await page.keyboard.type('!');
  await expect(source).toContainText('See [[README.md]] now | Next!');
});

test('wiki-link suggestions work in Visual Markdown panels and Source but stay out of code', async ({ page }) => {
  const root = await setup(page, '> Quote\n\n~~~js\nconst x = 1;\n~~~\n\nTail');
  const source = page.locator('#editorContainer .cm-content');
  await root.getByRole('button', { name: 'Edit block Markdown' }).click();
  const panel = root.getByRole('textbox', { name: 'Edit block Markdown' });
  await panel.press('End');
  await page.keyboard.type(' [[rea');
  const option = page.getByRole('option').filter({ hasText: 'README.md' });
  await expect(option).toBeVisible();
  // Escape must dismiss the open list even while the last keystroke refreshes it.
  await panel.press('d');
  await panel.press('Escape');
  await expect(option).toHaveCount(0);
  await expect(panel).toBeFocused();
  await page.keyboard.type('me');
  await expect(option).toBeVisible();
  await option.click();
  await expect(source).toContainText('> Quote [[README.md]]');
  await panel.press('Escape');
  await expect(root.locator('blockquote a.wiki-link')).toHaveText('README.md');
  await root.locator('pre').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' [[readme');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await source.click();
  await source.press('ControlOrMeta+End');
  await page.keyboard.type(' [[readme');
  await expect(option).toBeVisible();
  await expect(page.locator('#previewCommands')).toHaveCount(0);
  await option.click();
  await expect(source).toContainText('Tail [[README.md]]');
});

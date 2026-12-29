import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, openFile, setEditorSelection, test, waitForCollaborativeEditor, writeVaultFileAndResetCollab } from './helpers/app-fixture.js';

const path = 'preview-cursors.md';
const original = '# Team\n\nStart **bold** and more\n\n- First\n- Second\n\n~~~js\nconst a = 1;\n~~~\n\nA | B\n--- | ---\nOne | Two';

async function joinRoom(page, peer, content = original) {
  await writeVaultFileAndResetCollab(page, { path, content });
  await openFile(page, path, { userName: 'Alice' });
  await waitForCollaborativeEditor(page);
  await openFile(peer, path, { userName: 'Bob' });
  await waitForCollaborativeEditor(peer);
  return page.locator('#previewContent');
}

async function caretDistance(root, selector, offset) {
  return root.evaluate((el, { selector, offset }) => {
    const mark = el.querySelector('.preview-peer-caret');
    const target = el.querySelector(selector);
    if (!mark || !target) return Infinity;
    const text = document.createTreeWalker(target, NodeFilter.SHOW_TEXT).nextNode();
    const range = document.createRange();
    range.setStart(text, offset);
    range.collapse(true);
    const expected = range.getBoundingClientRect();
    const actual = mark.getBoundingClientRect();
    return Math.max(Math.abs(expected.left - actual.left), Math.abs(expected.top - actual.top));
  }, { selector, offset });
}

test('shows Markdown selections at the rendered text and follows the viewer between panes', async ({ page, browser, e2eServer }) => {
  const peer = await browser.newPage();
  try {
    const root = await joinRoom(page, peer);
    await setEditorSelection(peer, 'bold');
    const source = page.locator('#editorContainer');
    await expect(source.locator('.cm-ySelectionInfo')).toHaveText('Bob');
    await root.locator('h1').click();
    const name = root.locator('.preview-peer-name');
    await expect(name).toHaveText('Bob');
    await expect(name).toBeVisible();
    await expect(source.locator('.cm-ySelectionCaret')).toBeHidden();
    await expect.poll(() => caretDistance(root, 'strong', 0)).toBeLessThan(3);
    await expect(root.locator('.preview-peer-selection').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect.poll(() => caretDistance(root, 'strong', 0)).toBeLessThan(3);
    await page.locator('#toolbarOverflowToggle').click();
    await page.locator('#toggleCursorNamesBtn').click();
    await expect(name).toBeHidden();
    await expect(root.locator('.preview-peer-caret')).toBeVisible();
    await page.keyboard.press('Escape');
    await source.locator('.cm-content').click();
    await expect(source.locator('.cm-ySelectionCaret')).toBeVisible();
    await expect(root.locator('.preview-peer-caret')).toHaveCount(0);
    await page.locator('.view-btn[data-view="preview"]').click();
    await expect.poll(() => caretDistance(root, 'strong', 0)).toBeLessThan(3);
    expect(await readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe(original);
  } finally {
    await peer.close();
  }
  await expect(page.locator('.preview-peer-caret')).toHaveCount(0);
});

test('sends preview selections to Markdown and keeps a second preview in sync through typing', async ({ page, browser, e2eServer }) => {
  const peer = await browser.newPage();
  try {
    const root = await joinRoom(page, peer);
    const remote = peer.locator('#previewContent');
    await remote.locator('li').last().click();
    await peer.keyboard.press('ControlOrMeta+a');
    await expect(page.locator('#editorContainer .cm-ySelection')).toHaveText('Second');
    await root.locator('h1').click();
    await expect(root.locator('.preview-peer-name')).toHaveText('Bob');
    await expect.poll(() => caretDistance(root, 'li:last-child p', 6)).toBeLessThan(3);
    await peer.keyboard.type('Last');
    await expect(root.locator('li').last()).toHaveText('Last');
    await expect.poll(() => caretDistance(root, 'li:last-child p', 4)).toBeLessThan(3);
    await expect(root.locator('.preview-peer-selection')).toHaveCount(0);
    await expect(root.getByRole('textbox', { name: 'Edit preview text' })).toBeFocused();
    await peer.keyboard.press('Shift+ArrowLeft');
    await expect.poll(() => caretDistance(root, 'li:last-child p', 3)).toBeLessThan(3);
    await expect(root.locator('.preview-peer-selection')).toBeVisible();
    await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe(original.replace('Second', 'Last'));
  } finally {
    await peer.close();
  }
});

test('tracks table and code cursors in a reading preview and in active block editors', async ({ page, browser }) => {
  const peer = await browser.newPage();
  try {
    const root = await joinRoom(page, peer);
    const remote = peer.locator('#previewContent');
    await page.locator('#previewContainer').focus();
    await remote.locator('td').last().click();
    await peer.keyboard.press('End');
    await expect.poll(() => caretDistance(root, 'td:last-child', 3)).toBeLessThan(3);
    await root.locator('td').first().click();
    await expect.poll(() => caretDistance(root, 'td:last-child', 3)).toBeLessThan(3);
    await peer.keyboard.press('Escape');
    await remote.locator('pre code').click();
    await peer.keyboard.press('Home');
    await expect.poll(() => caretDistance(root, 'pre code', 0)).toBeLessThan(3);
    await page.keyboard.press('Escape');
    await root.locator('pre code').click();
    await peer.keyboard.press('Shift+ArrowRight');
    await expect.poll(() => caretDistance(root, 'pre code .cm-line', 1)).toBeLessThan(3);
    await expect(root.locator('.preview-peer-selection').first()).toBeVisible();
  } finally {
    await peer.close();
  }
});

test('anchors diagram presence to the frame and follows both users into diagram source', async ({ page, browser }) => {
  const peer = await browser.newPage();
  try {
    const content = 'Intro\n\n~~~mermaid\ngraph LR\nA --> B\n~~~\n\nAfter';
    const root = await joinRoom(page, peer, content);
    const remote = peer.locator('#previewContent');
    await expect(root.locator('.mermaid-frame svg').first()).toBeVisible();
    await root.getByText('Intro', { exact: true }).click();
    await remote.getByRole('button', { name: 'Edit diagram source' }).click();
    await peer.keyboard.press('Home');
    const caret = root.locator('.preview-peer-caret');
    await expect(caret).toBeVisible();
    const frame = root.locator('.mermaid-shell');
    await expect.poll(async () => Math.abs((await frame.boundingBox()).y - (await caret.boundingBox()).y)).toBeLessThan(2);
    await page.keyboard.press('Escape');
    await root.getByRole('button', { name: 'Edit diagram source' }).click();
    await expect.poll(() => caretDistance(root, '.preview-source-panel .cm-line', 0)).toBeLessThan(3);
    await peer.keyboard.press('ArrowRight');
    await expect.poll(() => caretDistance(root, '.preview-source-panel .cm-line', 1)).toBeLessThan(3);
    await expect(frame.locator('svg').first()).toBeVisible();
  } finally {
    await peer.close();
  }
});

test('keeps names and selections aligned after reflow and a source change above them in Visual', async ({ page, browser }) => {
  const peer = await browser.newPage();
  try {
    const content = 'Before\n\n' + 'Word '.repeat(80) + '**needle**\n\n- [ ] Task name';
    const root = await joinRoom(page, peer, content);
    await page.locator('.view-btn[data-view="preview"]').click();
    await setEditorSelection(peer, 'needle');
    await expect.poll(() => caretDistance(root, 'strong', 0)).toBeLessThan(3);
    await page.setViewportSize({ width: 850, height: 800 });
    await expect.poll(() => caretDistance(root, 'strong', 0)).toBeLessThan(3);
    await setEditorSelection(peer, 'Before', { collapse: true });
    await peer.keyboard.insertText('New paragraph\n\n');
    await setEditorSelection(peer, 'Task name');
    await expect(root.getByText('New paragraph', { exact: true })).toBeVisible();
    await expect.poll(() => caretDistance(root, '.task-list-label', 0)).toBeLessThan(3);
    await expect(root.locator('.preview-peer-name')).toHaveText('Bob');
  } finally {
    await peer.close();
  }
});

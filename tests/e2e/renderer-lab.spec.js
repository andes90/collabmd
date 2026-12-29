import { cp, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  expect, openFile, stubPlantUmlRender, test, waitForCollaborativeEditor,
  writeVaultFileAndResetCollab,
} from './helpers/app-fixture.js';

test('mixed Markdown keeps the gallery intact through Source and Visual edits', async ({ page, e2eServer }) => {
  test.slow();
  const path = 'renderer-lab/Overview.md';
  const fixture = join(import.meta.dirname, 'fixtures', 'renderer-lab');
  const content = await readFile(join(fixture, 'Overview.md'), 'utf8');
  const saved = () => readFile(join(e2eServer.vaultDir, path), 'utf8');
  await cp(fixture, join(e2eServer.vaultDir, 'renderer-lab'), { recursive: true });
  await writeVaultFileAndResetCollab(page, { path, content });
  await stubPlantUmlRender(page);
  // Keep the cross-renderer test independent of external players and the hosted draw.io runtime.
  await page.addInitScript(() => { window.GraphViewer = { processElements() {} }; });
  await page.route('https://www.youtube-nocookie.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '' }));
  await page.route('https://interactive-examples.mdn.mozilla.net/**', (route) => route.fulfill({ status: 204 }));

  await openFile(page, path);
  await waitForCollaborativeEditor(page);
  const root = page.locator('#previewContent');
  await expect(root.locator('h1')).toContainText('Renderer lab');
  await expect(root.locator('.frontmatter-block')).toBeVisible();
  await expect(root.locator('h6')).toContainText('Smallest heading');
  await expect(root.locator('.wiki-link-new')).toHaveText(['Unwritten']);
  await expect(root.locator('blockquote blockquote')).toContainText('nested');
  await expect(root.locator('[data-task-checkbox]').first()).toBeChecked();
  await expect(root.locator('#text-and-links + p')).toContainText('🚀');
  await expect(root.locator('#text-and-links + p')).toContainText('→ ← ↔ ⇒ ⇔');
  await root.locator('details details > summary').click();
  await expect(root.getByText('lantern', { exact: true })).toBeVisible();
  await expect(root.locator('.table-wrapper').first()).toContainText('Accepted | published');
  await expect(root.locator('.katex-block')).toBeVisible();
  await expect(root.locator('.katex-error')).toHaveCount(0);
  const go = root.locator('code.language-Go');
  await go.scrollIntoViewIfNeeded();
  await expect(go.getByText('func', { exact: true })).toBeVisible();
  await expect(root.locator('code.language-text')).toContainText('**literal** <br> :rocket: $x$ -> [[README]]');

  const diagrams = root.locator('.mermaid-shell, .plantuml-shell');
  await expect(diagrams).toHaveCount(13);
  for (const diagram of await diagrams.all()) {
    await diagram.scrollIntoViewIfNeeded();
    await expect(diagram.locator('.diagram-preview-frame svg').first()).toBeVisible();
  }
  await root.locator('.excalidraw-embed-placeholder').scrollIntoViewIfNeeded();
  const frame = root.frameLocator('.excalidraw-embed iframe');
  await expect(frame.locator('body')).toHaveAttribute('data-document-mode', 'preview');
  await expect(frame.locator('canvas').first()).toBeVisible();
  await root.locator('.drawio-embed-placeholder').scrollIntoViewIfNeeded();
  await expect(root.locator('.drawio-viewer-frame')).toHaveAttribute('data-mxgraph', /Approve/);
  await root.locator('#vault-views').scrollIntoViewIfNeeded();
  await expect(root.locator('.bases-shell')).toHaveCount(2);
  for (const base of await root.locator('.bases-shell').all()) await expect(base).toContainText('Overview.md');
  await root.locator('#media').scrollIntoViewIfNeeded();
  const images = root.locator('img[src*="checkpoints.svg"]');
  await expect(images).toHaveCount(2);
  await expect.poll(() => images.evaluateAll((nodes) => nodes.every((node) => node.naturalWidth > 0))).toBe(true);
  await expect(root.locator('.video-embed iframe')).toHaveAttribute('src', /youtube-nocookie/);
  await expect(root.locator('.video-embed video source')).toHaveAttribute('type', 'video/mp4');
  expect(await saved()).toBe(content);

  const svg = await root.locator('.mermaid-frame svg').first().elementHandle();
  const intro = root.locator('p').filter({ hasText: 'A field guide' }).first();
  await intro.click();
  await expect(root.locator('.tiptap')).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.insertText('Visual check. ');
  await page.keyboard.press('Escape');
  await expect.poll(saved).toBe(content.replace('A field guide', 'Visual check. A field guide'));
  const source = page.locator('#editorContainer .cm-content');
  await source.locator('.cm-line').filter({ hasText: 'Visual check.' }).click();
  await source.press('ControlOrMeta+z');
  await expect.poll(saved).toBe(content);
  await expect(intro).not.toContainText('Visual check.');
  await expect(root.locator('details details')).toHaveAttribute('open');
  await expect(root.locator('.diagram-preview-error-card')).toHaveCount(0);
  await expect(root.locator('.mermaid-frame svg')).toHaveCount(9);
  await expect(root.locator('.plantuml-frame svg')).toHaveCount(4);
  expect(await svg.evaluate((node) => node.isConnected)).toBe(true);
});

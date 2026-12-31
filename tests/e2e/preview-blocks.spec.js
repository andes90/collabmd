import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, openFile, stubPlantUmlRender, test, waitForCollaborativeEditor, writeVaultFileAndResetCollab } from './helpers/app-fixture.js';

const path = 'preview-blocks.md';

async function setup(page, content) {
  await writeVaultFileAndResetCollab(page, { path, content });
  await openFile(page, path);
  await waitForCollaborativeEditor(page);
  const root = page.locator('#previewContent');
  await expect(root).toHaveAttribute('data-render-phase', 'ready');
  return root;
}

test('reopens edited prose while retaining untouched preview controls in a long note', async ({ page, e2eServer }) => {
  const lines = Array.from({ length: 150 }, (_, i) => 'Note ' + i);
  const original = ['# Plan', 'First', '- [ ] Review', ...lines].join('\n\n');
  const root = await setup(page, original);
  const paragraph = root.locator('p').first();
  const task = root.getByRole('checkbox', { name: 'Review' });
  const checkbox = await task.elementHandle();
  for (const word of [' draft', ' revised']) {
    await paragraph.hover();
    await paragraph.click();
    await expect(root.getByRole('textbox', { name: 'Edit preview text' })).toBeFocused();
    await page.keyboard.press('End');
    await page.keyboard.insertText(word);
    await page.keyboard.press('Escape');
    await expect(paragraph).toContainText(word.trim());
    expect(await checkbox.evaluate((node) => node.isConnected)).toBe(true);
  }
  await task.click();
  await expect(task).toBeChecked();
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8'))
    .toBe(original.replace('First', 'First draft revised').replace('[ ]', '[x]'));
});

test('keeps Visual controls on their blocks when a paragraph shifts a task', async ({ page, e2eServer }) => {
  const root = await setup(page, '# Plan\n\nIntro\n\n- [ ] Review');
  await root.locator('p').first().click();
  const active = root.getByRole('textbox', { name: 'Edit preview text' });
  const task = active.getByRole('checkbox', { name: 'Review' });
  const checkbox = await task.elementHandle();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Next');
  await expect(active.getByRole('button', { name: 'Copy link to Plan' })).toHaveCount(1);
  expect(await checkbox.evaluate((node) => node.isConnected)).toBe(true);
  await task.click();
  await expect(task).toBeChecked();
  await expect(active).toBeFocused();
  await page.keyboard.press('Escape');
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8'))
    .toBe('# Plan\n\nIntro\n\nNext\n\n- [x] Review');
});

test('edits code literally, retains fence metadata, supports undo and restores highlighting', async ({ page, e2eServer }) => {
  const original = 'Before\n\n~~~~js info\nconst a = 1;\n~~~~  \n\nAfter';
  const root = await setup(page, original);
  const code = root.locator('pre > code');
  await code.click();
  const active = root.getByRole('textbox', { name: 'Edit code' });
  await expect(active).toBeFocused();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('const b = 2;\n// **literal**');
  await expect(page.locator('#editorContainer .cm-content')).toContainText('const b = 2;');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(active).toHaveText('const a = 1;');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(active).toContainText('literal');
  await expect(root.getByRole('button', { name: 'Copy code' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(code).toContainText('// **literal**');
  await expect(code.getByText('const', { exact: true })).toBeVisible();
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8'))
    .toBe(original.replace('const a = 1;', 'const b = 2;\n// **literal**'));
});

// Compare actual text colors, including unstyled punctuation, independently
// of how CodeMirror splits a line into DOM spans.
function codeColors(locator) {
  return locator.evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const colors = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const color = getComputedStyle(node.parentElement).color;
      for (const character of node.data.trim()) colors.push([character, color]);
    }
    return colors;
  });
}

test('matches Source highlighting in Visual before, during and after editing in both themes', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('collabmd-theme', 'dark'));
  const root = await setup(page, [
    '~~~Go info', 'func hello() { println("ok", 42) } // hi', '~~~',
    '', '~~~kt', 'val name = "sample"', '~~~',
    '', '~~~text', 'const x = "literal";', '~~~',
    '', '~~~unknown-js', 'const y = 2;', '~~~',
  ].join('\n'));
  const lines = page.locator('#editorContainer .cm-line');
  const source = lines.filter({ hasText: 'func hello' });
  const code = root.locator('code.language-Go');
  const kotlin = lines.filter({ hasText: 'val name' });
  await expect(kotlin.getByText('val', { exact: true })).toBeVisible();
  await expect.poll(() => codeColors(root.locator('code.language-kt'))).toEqual(await codeColors(kotlin));
  await expect(root.locator('code.language-text span, code.language-unknown-js span')).toHaveCount(0);
  await expect(source.getByText('func', { exact: true })).toBeVisible();
  const dark = await codeColors(source);
  expect(new Set(dark.map(([, color]) => color)).size).toBeGreaterThan(4);
  await expect.poll(() => codeColors(code)).toEqual(dark);
  await code.click();
  const active = root.getByRole('textbox', { name: 'Edit code' });
  await expect(active).toBeFocused();
  await expect.poll(() => codeColors(active)).toEqual(dark);
  await page.keyboard.press('Escape');
  await page.locator('#themeToggleBtn').click();
  await expect.poll(() => codeColors(source)).not.toEqual(dark);
  const light = await codeColors(source);
  await expect.poll(() => codeColors(code)).toEqual(light);
  await code.click();
  await expect.poll(() => codeColors(active)).toEqual(light);
  await page.keyboard.press('Escape');
  await expect.poll(() => codeColors(code)).toEqual(light);
});

test('defers offscreen highlighting and keeps large code blocks literal', async ({ page }) => {
  const large = 'const a = "<img src=x>";\n'.repeat(1000);
  const root = await setup(page, '~~~js\n' + large + '~~~\n\n~~~ruby\ndef hello\nend\n~~~');
  const first = root.locator('code.language-js');
  await expect(first).toHaveText(large);
  await expect(first.locator('span, img')).toHaveCount(0);
  const ruby = root.locator('code.language-ruby');
  await expect(ruby.locator('span')).toHaveCount(0);
  await ruby.scrollIntoViewIfNeeded();
  await expect(ruby.getByText('def', { exact: true })).toBeVisible();
});

test('keeps pasted delimiters inside a previously empty code block and respects the Visual editing lock', async ({ page, e2eServer }) => {
  const root = await setup(page, '```text\n```\n\nTail');
  await page.locator('#previewContainer').press('Enter');
  await expect(root.getByRole('textbox', { name: 'Edit code' })).toBeFocused();
  await page.keyboard.insertText('inside\n```\nend');
  await page.keyboard.press('Escape');
  await expect(root.locator('pre code')).toHaveText('inside\n```\nend');
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe('````text\ninside\n```\nend\n````\n\nTail');
  await page.locator('.view-btn[data-view="preview"]').click();
  await page.getByRole('button', { name: 'Lock visual editing' }).click();
  await root.locator('pre code').click();
  await expect(root.getByRole('textbox')).toHaveCount(0);
});

test('edits rich table cells, navigates by keyboard and preserves alignment, escaped pipes and padding', async ({ page, e2eServer }) => {
  const original = 'Before\n\n| Item | Details |\n| :--- | ---: |\n| One  | A \\| B |\n| Two  |  |\n\nAfter';
  const root = await setup(page, original);
  await root.getByRole('columnheader', { name: 'Item' }).click();
  const active = root.getByRole('textbox', { name: 'Edit table' });
  await expect(active).toBeFocused();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Name');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ControlOrMeta+b');
  await expect(active.locator('strong')).toHaveText('One');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await page.keyboard.type('X|Y');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.type('Last');
  await page.keyboard.press('Escape');
  const expected = original.replace('Item', 'Name').replace('One', '**One**').replace('Two  |  |', 'Last  | X\\|Y |');
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe(expected);
  await expect(root.locator('td')).toHaveText(['One', 'A | B', 'Last', 'X|Y']);
  await expect(root.getByRole('separator')).toHaveCount(2);
});

test('edits fenced Mermaid with the previous diagram visible and refreshes its controls', async ({ page, e2eServer }) => {
  const original = 'Intro\n\n~~~mermaid\ngraph TD\nA --> B\n~~~\n\nTail';
  const root = await setup(page, original);
  const frame = root.locator('.mermaid-frame svg').first();
  await expect(frame).toBeVisible();
  await root.getByRole('button', { name: 'Edit diagram source' }).click();
  const edit = root.getByRole('textbox', { name: 'Edit diagram source' });
  await expect(edit).toBeFocused();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('graph TD\nA --> Updated');
  await expect(frame).toBeVisible();
  await expect(page.locator('#editorContainer .cm-content')).toContainText('Updated');
  await root.getByRole('button', { name: 'Done' }).click();
  await expect(frame).toContainText('Updated');
  await expect(root.getByRole('button', { name: 'Zoom in' })).toBeVisible();
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe(original.replace('--> B', '--> Updated'));
  await page.locator('.view-btn[data-view="preview"]').click();
  await page.getByRole('button', { name: 'Lock visual editing' }).click();
  await expect(root.locator('[data-preview-source-action]')).toBeHidden();
});

test('edits a PlantUML fence and preserves the puml alias', async ({ page, e2eServer }) => {
  await page.route('**/api/plantuml/render', async (route) => {
    const label = route.request().postData().includes('Updated') ? 'Updated' : 'Hello';
    await route.fulfill({ json: { ok: true, svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 48"><text x="8" y="28">' + label + '</text></svg>' } });
  });
  const original = '~~~puml\n@startuml\nAlice -> Bob: Hello\n@enduml\n~~~';
  const root = await setup(page, original);
  const frame = root.locator('.plantuml-frame svg').first();
  await expect(frame).toContainText('Hello');
  await root.getByRole('button', { name: 'Edit diagram source' }).click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('@startuml\nAlice -> Bob: Updated\n@enduml');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(frame).toContainText('Updated');
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe(original.replace('Hello', 'Updated'));
});

test('edits properties, table structure and a quote in place without changing surrounding blocks', async ({ page, e2eServer }) => {
  const original = '---\ntitle: Old\n---\n\nA | B\n--- | ---\n1 | 2\n\n> Quote\n\nTail';
  const root = await setup(page, original);
  for (const [label, text] of [
    ['Edit properties', '---\ntitle: New\n---'],
    ['Edit table Markdown', 'A | B\n--- | ---\n1 | 2\n3 | 4'],
    ['Edit block Markdown', '> **Updated**'],
  ]) {
    await root.getByRole('button', { name: label }).click();
    await expect(root.getByRole('textbox', { name: label })).toBeFocused();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText(text);
    await page.keyboard.press('Escape');
    await expect(root.getByRole('textbox')).toHaveCount(0);
    await expect(root).toHaveAttribute('data-render-phase', 'ready');
  }
  await expect(root.locator('td')).toHaveText(['1', '2', '3', '4']);
  await expect(root.locator('blockquote strong')).toHaveText('Updated');
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe(
    original.replace('Old', 'New').replace('1 | 2', '1 | 2\n3 | 4').replace('Quote', '**Updated**'),
  );
});

test('switches directly between prose, code and table cells after typing', async ({ page, e2eServer }) => {
  const original = 'Intro\n\n~~~js\nlet a\n~~~\n\nName | Count\n--- | ---\nFirst | 1\n\nEnd';
  const root = await setup(page, original);
  for (const [selector, name] of [
    ['p:first-child', 'Edit preview text'],
    ['pre code', 'Edit code'],
    ['td:first-child', 'Edit table'],
    ['p:last-child', 'Edit preview text'],
  ]) {
    await root.locator(selector).click();
    await expect(root.getByRole('textbox', { name })).toBeFocused({ timeout: 3000 });
    await page.keyboard.press('End');
    await page.keyboard.type('X');
  }
  await page.keyboard.press('Escape');
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe(
    original.replace('Intro', 'IntroX').replace('let a', 'let aX').replace('First', 'FirstX').replace('End', 'EndX'),
  );
});

test('edits math and task Markdown while preserving task controls and original syntax', async ({ page, e2eServer }) => {
  const original = '$$\nx+1\n$$\n\n- [X] Task\n\nEnd';
  const root = await setup(page, original);
  await root.locator('.katex-block').getByRole('button', { name: 'Edit block Markdown' }).click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('$$\nx+2\n$$');
  await page.keyboard.press('Escape');
  await expect(root.locator('annotation')).toHaveText('x+2');
  await root.locator('li').getByRole('button', { name: 'Edit block Markdown' }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' revised');
  await page.keyboard.press('Escape');
  await expect(root.getByRole('checkbox', { name: 'Task revised' })).toBeChecked();
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe(original.replace('1', '2').replace('Task', 'Task revised'));
});

test('repairs a failed Mermaid diagram in place without editing a referenced file', async ({ page, e2eServer }) => {
  const original = '~~~mermaid\ninvalid diagram\n~~~\n\n![[linked.mmd]]';
  const linked = 'graph LR\nFile --> Reference';
  await writeVaultFileAndResetCollab(page, { path: 'linked.mmd', content: linked });
  const root = await setup(page, original);
  await expect(root.locator('.diagram-preview-error-card')).toBeVisible();
  await root.getByRole('button', { name: 'Edit diagram source' }).click();
  const edit = root.getByRole('textbox', { name: 'Edit diagram source' });
  await expect(edit).toHaveText('invalid diagram');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('graph LR\nA --> Repaired');
  await page.keyboard.press('Escape');
  await expect(root.locator('.mermaid-frame').first()).toContainText('Repaired');
  await expect(root.locator('.diagram-preview-error-card')).toHaveCount(0);
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe(original.replace('invalid diagram', 'graph LR\nA --> Repaired'));
  expect(await readFile(join(e2eServer.vaultDir, 'linked.mmd'), 'utf8')).toBe(linked);
});

test('two writers can edit the same fence and separate table cells without losing edits', async ({ page, browser, e2eServer }) => {
  const original = '~~~js\nlet a\n~~~\n\nName | Count\n--- | ---\nFirst | 1';
  const root = await setup(page, original);
  const peer = await browser.newPage();
  try {
    await openFile(peer, path, { userName: 'Peer' });
    await waitForCollaborativeEditor(peer);
    const peerRoot = peer.locator('#previewContent');
    await root.locator('pre code').click();
    await peerRoot.locator('pre code').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' = 1');
    await expect(peerRoot.getByRole('textbox', { name: 'Edit code' })).toHaveText('let a = 1');
    await peer.keyboard.press('Home');
    await peer.keyboard.type('// ');
    await expect(root.getByRole('textbox', { name: 'Edit code' })).toHaveText('// let a = 1');
    await page.keyboard.press('Escape');
    await peer.keyboard.press('Escape');
    await expect(root.locator('pre code')).toContainText('// let a = 1');
    await root.locator('td').first().click();
    await peerRoot.locator('td').last().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' row');
    await expect(peerRoot.locator('td').first()).toHaveText('First row');
    await peer.keyboard.press('End');
    await peer.keyboard.type('2');
    await expect(root.locator('td').last()).toHaveText('12');
    await page.keyboard.press('Escape');
    await peer.keyboard.press('Escape');
    await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe(
      original.replace('let a', '// let a = 1').replace('First | 1', 'First row | 12'),
    );
  } finally {
    await peer.close();
  }
});

for (const [file, selector] of [
  ['sample-mermaid.mmd', '.mermaid-frame svg'],
  ['sample-excalidraw.excalidraw', '.excalidraw-embed iframe'],
  ['sample-plantuml.puml', '.plantuml-frame svg'],
  ['visual.drawio', '.drawio-embed'],
  ['visual.base', '.bases-shell'],
  ['visual.svg', 'img[alt="visual"]'],
]) {
  test('Visual embeds ' + file + ' without leaving the editor', async ({ page, e2eServer }) => {
    if (file.endsWith('.puml')) await stubPlantUmlRender(page);
    if (file.endsWith('.drawio')) await writeVaultFileAndResetCollab(page, {
      path: file, content: '<mxfile><diagram name="Page-1"><mxGraphModel><root><mxCell id="0"/></root></mxGraphModel></diagram></mxfile>',
    });
    if (file.endsWith('.base')) await writeVaultFileAndResetCollab(page, {
      path: file, content: 'views:\n  - type: table\n    name: All\n    order: [file.name]',
    });
    if (file.endsWith('.svg')) await writeFile(join(e2eServer.vaultDir, file), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"/>');
    const root = await setup(page, 'Intro');
    await page.locator('.view-btn[data-view="preview"]').click();
    await root.locator('p').click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('![[');
    const picker = page.getByRole('listbox', { name: 'Embed file' });
    await expect(picker).toBeVisible();
    await expect(picker.getByRole('option', { name: 'README.md' })).toHaveCount(0);
    await page.keyboard.type(file);
    const option = picker.getByRole('option', { name: file, exact: true });
    await expect(option).toBeVisible();
    if (file.endsWith('.excalidraw')) await option.click();
    else await page.keyboard.press('Enter');
    await expect(picker).toHaveCount(0);
    await expect(root.locator('.wiki-link')).toHaveCount(0);
    await expect(root.locator(selector).first()).toBeVisible();
    await expect(root.locator('.tiptap')).toBeFocused();
    if (file.endsWith('.excalidraw')) {
      await page.keyboard.press('ControlOrMeta+z');
      await expect(root.locator(selector)).toHaveCount(0);
      await expect(root.locator('.tiptap')).toContainText('![[sample-excalidraw.excalidraw');
      await page.keyboard.press('ControlOrMeta+Shift+z');
      await expect(root.locator(selector)).toBeVisible();
    }
    await page.keyboard.press('Enter');
    await page.keyboard.type('Continue');
    await expect(root.locator('.tiptap > p').last()).toHaveText('Continue');
    await expect(root.locator('.tiptap > p').last()).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
    await expect(root.locator(selector).first()).toBeVisible();
    await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe('Intro\n\n![[' + file + ']]\n\nContinue');
  });
}

test('Visual renders a completed embed with an alias and deletes it as one item', async ({ page, e2eServer }) => {
  const root = await setup(page, 'See');
  await root.locator('p').click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' ![[sample-mermaid.mmd|Flow]]');
  await expect(root.locator('.mermaid-shell[data-mermaid-label="Flow"] svg').first()).toBeVisible();
  await expect(root.locator('.tiptap')).toBeFocused();
  await page.keyboard.press('Backspace');
  await expect(root.locator('.mermaid-shell')).toHaveCount(0);
  await page.keyboard.type('next');
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe('See next');
});

test('keeps embedded frames aligned with their placeholders while editing nearby text', async ({ page }) => {
  const root = await setup(page, '# Heading\n\nIntro\n\n![[sample-excalidraw.excalidraw]]\n\nEnd');
  const frame = root.locator('.excalidraw-embed');
  const placeholder = root.locator('.excalidraw-embed-placeholder');
  const offset = async () => Math.abs((await frame.boundingBox()).y - (await placeholder.boundingBox()).y);
  await expect(frame).toBeVisible();
  await expect.poll(offset).toBeLessThan(2);
  await root.getByText('Intro', { exact: true }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('New line');
  await expect(root.getByRole('textbox', { name: 'Edit preview text' })).toBeFocused();
  await expect.poll(offset).toBeLessThan(2);
  await page.keyboard.press('Escape');
  await expect(root.getByText('New line', { exact: true })).toBeVisible();
  await expect.poll(offset).toBeLessThan(2);
});

test('handles first clicks on folds and diagram controls immediately after typing in the full sample', async ({ page }) => {
  await stubPlantUmlRender(page);
  const root = await setup(page, await readFile('test-vault/sample-full.md', 'utf8'));
  const edit = async () => {
    await root.locator('p').filter({ hasText: 'CollabMD turns' }).first().click({ position: { x: 2, y: 10 } });
    await expect(root.locator('.tiptap')).toBeFocused();
    await page.keyboard.type('X');
  };
  const fold = root.locator('#system-architecture .preview-heading-fold-button');
  const mermaid = root.locator('.mermaid-shell').first();
  await edit();
  await fold.click();
  await expect(mermaid).toBeHidden();
  await edit();
  await fold.click();
  await expect(mermaid).toBeVisible();
  await mermaid.scrollIntoViewIfNeeded();
  const zoom = mermaid.locator('.mermaid-zoom-label');
  await expect(zoom).toHaveText(/\d+%/);
  const initial = await zoom.innerText();
  await edit();
  await mermaid.getByRole('button', { name: 'Zoom in' }).click();
  await expect(zoom).not.toHaveText(initial);
  for (const selector of ['.mermaid-shell', '.plantuml-shell', '.excalidraw-embed']) {
    const diagram = root.locator(selector).first();
    await diagram.scrollIntoViewIfNeeded();
    const maximize = diagram.getByRole('button', { name: 'Maximize diagram' });
    await expect(maximize).toBeVisible();
    await edit();
    await maximize.click();
    const overlay = page.locator('.is-maximized').first();
    await overlay.getByRole('button', { name: 'Restore diagram size' }).click();
    await expect(overlay).toHaveCount(0);
    await expect(diagram).toBeVisible();
  }
  await mermaid.getByRole('button', { name: 'Maximize diagram' }).click();
  await page.locator('.mermaid-shell.is-maximized').getByRole('button', { name: 'Edit diagram source' }).click();
  await expect(root.getByRole('textbox', { name: 'Edit diagram source' })).toBeFocused();
  await expect(page.locator('.is-maximized')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(mermaid).toBeVisible();
});

for (const [file, content] of [
  ['flow.mmd', 'graph TD\nA --> Before\n'],
  ['sequence.puml', '@startuml\nAlice -> Bob: Before\n@enduml\n'],
]) {
  test('edits standalone ' + file + ' in Visual without writing the preview fence', async ({ page, e2eServer }) => {
    await stubPlantUmlRender(page);
    await writeVaultFileAndResetCollab(page, { path: file, content });
    await openFile(page, file);
    await waitForCollaborativeEditor(page);
    await page.locator('.view-btn[data-view="preview"]').click();
    const root = page.locator('#previewContent');
    const pencil = root.getByRole('button', { name: 'Edit diagram source' });
    await pencil.click();
    const panel = root.getByRole('textbox', { name: 'Edit diagram source' });
    await expect(panel).toBeFocused();
    await expect(panel).toContainText('Before');
    await page.keyboard.press('ControlOrMeta+a');
    const updated = content.replace('Before', 'After');
    await page.keyboard.insertText(updated);
    await root.getByRole('button', { name: 'Done' }).click();
    await expect(pencil).toBeVisible();
    await expect.poll(() => readFile(join(e2eServer.vaultDir, file), 'utf8')).toBe(updated);
    await page.getByRole('button', { name: 'Lock visual editing' }).click();
    await expect(pencil).toBeHidden();
  });
}

test('keeps one Visual editor through tables, code, re-renders, lock and Split', async ({ page, e2eServer }) => {
  const original = 'Start\n\nA | B\n--- | ---\nOne | Two\n\n~~~js\nconst n = 1;\n~~~\n\n| X | Y |\n| --- | --- |\n| Three | Four |\n\nEnd';
  const root = await setup(page, original);
  await page.locator('.view-btn[data-view="preview"]').click();
  const editor = root.locator('.tiptap');
  await expect(editor).toHaveAttribute('contenteditable', 'false');
  const instance = await editor.evaluateHandle((dom) => dom.editor);
  const sameEditor = () => editor.evaluate((dom, initial) => dom.editor === initial && !initial.isDestroyed, instance);
  await root.locator('p').first().click();
  await expect(editor).toBeFocused();
  const paragraph = await editor.locator('p').first().elementHandle();
  await editor.press('End');
  await page.keyboard.type('!');
  for (const name of ['One', 'Four']) {
    await editor.getByRole('cell', { name }).click();
    await expect(editor).toHaveAccessibleName('Edit table');
    await expect(editor).toBeFocused();
    await editor.press('End');
    await page.keyboard.type('!');
    expect(await paragraph.evaluate((p) => p.isConnected)).toBe(true);
  }
  await editor.locator('p').last().click();
  await expect(editor).toHaveAccessibleName('Edit preview text');
  await editor.press('End');
  await page.keyboard.type('!');
  await editor.press('Escape');
  await expect(root.locator('p').last()).toHaveText('End!');
  await expect(editor).toHaveAttribute('contenteditable', 'false');
  expect(await sameEditor()).toBe(true);
  await root.locator('pre code').click();
  await expect(root.getByRole('textbox', { name: 'Edit code' })).toBeFocused();
  expect(await sameEditor()).toBe(true);
  await page.keyboard.press('Escape');
  await page.locator('#previewLock').click();
  await root.locator('p').first().click();
  await expect(editor).toHaveAttribute('contenteditable', 'false');
  await page.locator('#previewLock').click();
  await page.locator('.view-btn[data-view="split"]').click();
  await root.locator('p').first().click();
  await expect(editor).toBeFocused();
  expect(await sameEditor()).toBe(true);
  await editor.press('Escape');
  const expected = original.replace('Start', 'Start!').replace('One', 'One!').replace('Four', 'Four!').replace('End', 'End!');
  await expect.poll(() => readFile(join(e2eServer.vaultDir, path), 'utf8')).toBe(expected);
  const source = page.locator('#editorContainer .cm-content');
  await source.click();
  await source.press('ControlOrMeta+End');
  await page.keyboard.type(' Updated');
  await expect(root.locator('p').last()).toHaveText('End! Updated');
  await root.locator('p').last().click();
  await expect(editor).toBeFocused();
  expect(await sameEditor()).toBe(true);
  await page.locator('#fileTree .file-tree-file[data-path="README.md"]').click();
  await expect.poll(() => instance.evaluate((initial) => initial.isDestroyed)).toBe(true);
  await expect(root.locator('.tiptap')).toHaveCount(1);
  expect(await sameEditor()).toBe(false);
});

test('opens the correct table source from a mixed Visual document', async ({ page }) => {
  const root = await setup(page, '- [ ] Plan\n\nA | B\n--- | ---\nOne | Two\n\nEnd');
  await root.locator('.task-list-label').click();
  await expect(root.locator('.tiptap')).toBeFocused();
  await root.getByRole('button', { name: 'Edit table Markdown' }).click();
  const panel = root.getByRole('textbox', { name: 'Edit table Markdown' });
  await expect(panel).toBeFocused();
  await expect(panel).toContainText('One | Two');
  await panel.press('Escape');
  await expect(root.getByRole('checkbox', { name: 'Plan' })).not.toBeChecked();
});

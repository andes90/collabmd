import {
  createScrollSyncRegressionDocument,
  expect,
  getHeavyPreviewCounts,
  getPreviewHeadingOffset,
  getVisibleEditorLineNumbers,
  openFile,
  openSampleFull,
  replaceEditorContent,
  test,
  waitForHeavyPreviewContent,
  writeVaultFileAndResetCollab,
} from './helpers/app-fixture.js';

const OUTLINE_TEST_DOCUMENT = `# My Vault

Welcome to the test vault.

## Links

- [[daily/2026-03-05]]
- [[projects/collabmd]]
`;

const FRONTMATTER_OUTLINE_DOCUMENT = `---
title: Frontmatter test
tags:
  - preview
  - outline
summary: Keeps headings aligned
---

# My Vault

Welcome to the test vault.

## Links

- [[daily/2026-03-05]]
- [[projects/collabmd]]

${Array.from({ length: 40 }, (_, index) => `- Follow-up note ${index + 1}`).join('\n')}
`;

const FRAGMENT_LINK_DOCUMENT = `# My Vault

- [Jump to section](#section-a)
- [Back to top](#top)

## Section A

Target content
`;

const DUPLICATE_SUBHEADING_DOCUMENT = `# My Vault

## Approach A

#### Pros

- Alpha

## Approach B

#### Pros

- Beta
`;

async function createLinkedMentionFiles(page, {
  count = 12,
  target = 'projects/collabmd',
} = {}) {
  for (let index = 0; index < count; index += 1) {
    const response = await page.request.post('/api/file', {
      data: {
        content: `# Mention ${index + 1}\n\n- [[${target}]]\n`,
        path: `linked-mention-${index + 1}.md`,
      },
    });

    expect(response.ok()).toBeTruthy();
  }
}

test('checking and unchecking a task keeps both panes still after scrolling Source', async ({ page }) => {
  const path = 'task-scroll.md';
  const content = Array.from({ length: 42 }, (_, index) => (
    `## Chapter ${index}\n\nReview notes.\n\n- [ ] Check ${index}\n- [x] Test ${index}\n- [ ] Write ${index}`
  )).join('\n\n');
  await writeVaultFileAndResetCollab(page, { path, content });
  await openFile(page, path);
  const source = page.locator('#editorContainer .cm-scroller');
  const preview = page.locator('#previewContainer');
  const task = preview.getByRole('checkbox', { name: 'Check 41', exact: true });
  await expect(task).toBeAttached();
  await source.hover();
  await page.mouse.wheel(0, 10000);
  await expect(task).toBeInViewport({ ratio: 1 });

  // Scroll sync runs on a later frame than the checkbox render.
  const positions = () => page.evaluate(async () => {
    for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame);
    return ['#editorContainer .cm-scroller', '#previewContainer'].map((selector) => document.querySelector(selector).scrollTop);
  });
  const before = await positions();
  for (const checked of [true, false]) {
    await task.click();
    await expect(task).toBeChecked({ checked });
    await expect(source).toContainText(checked ? '- [x] Check 41' : '- [ ] Check 41');
    expect(await positions()).toEqual(before);
  }
});

test('keeps preview and outline aligned when scrolling list-heavy editor content', async ({ page }) => {
  await openFile(page, 'README.md');

  await replaceEditorContent(page, createScrollSyncRegressionDocument());
  await expect(page.locator('#previewContent')).toContainText('Second section item 80.');

  await page.locator('#outlineToggle').click();
  await expect(page.locator('#outlinePanel')).toBeVisible();

  const targetEditorLine = page.locator('.cm-line', { hasText: 'Second section item 52 sync target.' }).first();
  await targetEditorLine.evaluate((element) => {
    element.scrollIntoView({ block: 'start' });
  });

  await expect.poll(async () => {
    const activeItem = page.locator('#outlineNav .outline-item.active').first();
    return activeItem.textContent();
  }).toContain('Second section');

  const targetPreviewOffset = await page.locator('#previewContent li', { hasText: 'Second section item 52 sync target.' }).evaluate((item) => {
    const container = document.getElementById('previewContainer');
    const containerRect = container.getBoundingClientRect();
    const itemRect = item.getBoundingClientRect();
    return Math.abs(itemRect.top - containerRect.top);
  });

  expect(targetPreviewOffset).toBeLessThan(220);
});

for (const mobile of [false, true]) {
  test(`keeps the selected Visual heading in Source on ${mobile ? 'mobile' : 'desktop'}`, async ({ page }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    await writeVaultFileAndResetCollab(page, {
      path: 'read-to-write.md',
      content: '# Start\n\n' + 'Paragraph\n\n'.repeat(240) + '## Middle\n\nResume here\n\n' + 'Body\n\n'.repeat(200) + '## Last\n\nEnd',
    });
    await openFile(page, 'read-to-write.md', { waitFor: 'preview' });
    const read = page.locator(mobile ? '#mobileViewToggle' : '.view-btn[data-view="preview"]');
    const write = page.locator(mobile ? '#mobileViewToggle' : '.view-btn[data-view="editor"]');
    if (!mobile) await read.click();
    const firstHeading = await page.locator('#previewContent h1').elementHandle();
    for (const title of ['Middle', 'Last']) {
      if (title === 'Last') await read.click();
      await page.locator('#outlineToggle').click();
      await page.locator('#outlineNav').getByRole('button', { name: title, exact: true }).click();
      await expect(page.locator('#previewContent h2', { hasText: title })).toBeInViewport();
      await write.click();
      const line = page.locator('.cm-line', { hasText: '## ' + title });
      await expect(line).toBeInViewport();
      if (title === 'Middle') {
        await expect.poll(() => line.evaluate((el) => (
          Math.abs(el.getBoundingClientRect().top - el.closest('.cm-scroller').getBoundingClientRect().top)
        ))).toBeLessThan(20);
      }
    }

    await read.click();
    await page.locator('#outlineToggle').click();
    await page.locator('#outlineNav').getByRole('button', { name: 'Last', exact: true }).click();
    await expect(page.locator('#previewContent h2', { hasText: 'Last' })).toBeInViewport();
    // Real scroll input releases the outline's pinned heading during layout changes.
    const paragraph = page.locator('#previewContent p', { hasText: 'Resume here' });
    const pane = await page.locator('#previewContainer').boundingBox();
    await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
    await page.mouse.wheel(0, (await paragraph.boundingBox()).y - pane.y);
    await expect(paragraph).toBeInViewport();
    await write.click();
    await expect(page.locator('.cm-line', { hasText: 'Resume here' })).toBeInViewport();
    // An unchanged preview should survive the round trips through Source.
    expect(await firstHeading.evaluate((heading) => heading.isConnected)).toBe(true);
    await replaceEditorContent(page, '# Changed in Source');
    await read.click();
    await expect(page.locator('#previewContent h1')).toHaveText('Changed in Source');
  });
}

test('scrolls the editor to the selected heading when navigating from the outline', async ({ page }) => {
  await openFile(page, 'README.md');

  await replaceEditorContent(page, createScrollSyncRegressionDocument());
  await expect(page.locator('#previewContent')).toContainText('Second section item 80.');

  await page.locator('#outlineToggle').click();
  await expect(page.locator('#outlinePanel')).toBeVisible();
  await page.locator('#outlineNav .outline-item', { hasText: 'Second section' }).click();

  const editorHeadingOffset = await page.locator('.cm-line', { hasText: '## Second section' }).first().evaluate((line) => {
    const scroller = document.querySelector('.cm-scroller');
    const scrollerRect = scroller.getBoundingClientRect();
    const lineRect = line.getBoundingClientRect();
    return Math.abs(lineRect.top - scrollerRect.top);
  });

  expect(editorHeadingOffset).toBeLessThan(220);

  const previewHeadingOffset = await page.locator('#previewContent h2', { hasText: 'Second section' }).evaluate((heading) => {
    const container = document.getElementById('previewContainer');
    const containerRect = container.getBoundingClientRect();
    const headingRect = heading.getBoundingClientRect();
    return Math.abs(headingRect.top - containerRect.top);
  });

  expect(previewHeadingOffset).toBeLessThan(220);
  await expect(page.locator('#outlineNav .outline-item.active').first()).toHaveText('Second section');
});

test('keeps the preview pinned to the top when a file first opens at the top of the editor', async ({ page }) => {
  await openFile(page, 'showcase.md');
  await expect(page.locator('#previewContent h1', { hasText: 'CollabMD Workspace Tour' })).toBeVisible();

  await expect.poll(async () => (
    page.locator('#previewContainer').evaluate((element) => Math.round(element.scrollTop))
  ), { timeout: 15000 }).toBe(0);

  const previewHeadingOffset = await page.locator('#previewContent h1', { hasText: 'CollabMD Workspace Tour' }).evaluate((heading) => {
    const container = document.getElementById('previewContainer');
    const containerRect = container.getBoundingClientRect();
    const headingRect = heading.getBoundingClientRect();
    return Math.abs(headingRect.top - containerRect.top);
  });

  expect(previewHeadingOffset).toBeLessThan(80);
});

test('keeps the linked mentions dock reachable while preview scrolls and expands it without moving the document', async ({ page }) => {
  await openFile(page, 'README.md', { waitFor: 'preview' });
  await createLinkedMentionFiles(page, { count: 12 });
  await openFile(page, 'projects/collabmd.md', { waitFor: 'preview' });
  await expect(page.locator('#previewContent')).toHaveAttribute('data-render-phase', 'ready', { timeout: 60000 });

  const dock = page.locator('#backlinksPanel .backlinks-panel-dock');
  const dockHeader = dock.locator('.backlinks-header');

  await expect(dock).toBeVisible();
  await expect.poll(async () => Number.parseInt(await dock.locator('.backlinks-count').textContent() || '0', 10)).toBeGreaterThan(10);

  const measureDockAlignment = async () => page.evaluate(() => {
    const dockElement = document.querySelector('#backlinksPanel .backlinks-panel-dock');
    const contentElement = document.getElementById('previewContent');
    const dockRect = dockElement.getBoundingClientRect();
    const contentRect = contentElement.getBoundingClientRect();

    return Math.round(dockRect.left - contentRect.left);
  });

  const splitAlignment = await measureDockAlignment();
  expect(splitAlignment).toBeGreaterThanOrEqual(0);

  const positions = [];
  for (const progress of [0, 0.5, 0.9]) {
    // Keep the preview scroll moving while the dock should remain fixed to preview chrome.
    // The measurement is taken against the preview body rather than the viewport.
    // That makes the assertion resilient in split and preview-only layouts.
    // It also directly checks the intended contract: anchored inside preview chrome.
    // `progress` is intentionally coarse to exercise top, middle, and near-bottom.
    const snapshot = await page.locator('#previewContainer').evaluate((element, nextProgress) => {
      const maxScrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
      element.scrollTop = Math.round(maxScrollTop * nextProgress);

      const panel = document.querySelector('#backlinksPanel .backlinks-panel-dock');
      const previewBody = document.querySelector('.preview-body');
      const panelRect = panel.getBoundingClientRect();
      const previewBodyRect = previewBody.getBoundingClientRect();

      return {
        bottomOffset: Math.round(previewBodyRect.bottom - panelRect.bottom),
        top: Math.round(panelRect.top),
      };
    }, progress);

    positions.push(snapshot);
  }

  expect(Math.abs(positions[0].bottomOffset - positions[1].bottomOffset)).toBeLessThanOrEqual(2);
  expect(Math.abs(positions[1].bottomOffset - positions[2].bottomOffset)).toBeLessThanOrEqual(2);
  expect(Math.abs(positions[0].top - positions[1].top)).toBeLessThanOrEqual(2);
  expect(Math.abs(positions[1].top - positions[2].top)).toBeLessThanOrEqual(2);

  const scrollTopBeforeExpand = await page.locator('#previewContainer').evaluate((element) => element.scrollTop);
  await dockHeader.click();
  await expect(dock).toHaveClass(/expanded/);
  await page.evaluate(() => new Promise((resolveFrame) => {
    requestAnimationFrame(() => requestAnimationFrame(resolveFrame));
  }));

  const scrollTopAfterExpand = await page.locator('#previewContainer').evaluate((element) => element.scrollTop);
  expect(Math.abs(scrollTopAfterExpand - scrollTopBeforeExpand)).toBeLessThanOrEqual(1);

  const bodyMetrics = await dock.locator('.backlinks-body').evaluate((element) => ({
    clientHeight: element.clientHeight,
    overflowY: window.getComputedStyle(element).overflowY,
    scrollHeight: element.scrollHeight,
  }));

  expect(bodyMetrics.overflowY).toBe('auto');
  expect(bodyMetrics.scrollHeight).toBeGreaterThan(bodyMetrics.clientHeight);

  await page.locator('.view-btn[data-view="preview"]').click();
  await expect(page.locator('#editorLayout')).toHaveAttribute('data-view', 'preview');
  await expect(dock).toBeVisible();

  const previewModeMetrics = await page.evaluate(() => {
    const dockElement = document.querySelector('#backlinksPanel .backlinks-panel-dock');
    const previewBody = document.querySelector('.preview-body');
    const dockRect = dockElement.getBoundingClientRect();
    const previewBodyRect = previewBody.getBoundingClientRect();
    const rootStyles = getComputedStyle(document.documentElement);
    const rootFontSize = Number.parseFloat(rootStyles.fontSize) || 16;
    const rawInset = rootStyles.getPropertyValue('--space-6').trim();
    let expectedInset = Number.parseFloat(rawInset) || 24;
    if (rawInset.endsWith('rem')) {
      expectedInset *= rootFontSize;
    }

    return {
      bottomOffset: Math.round(previewBodyRect.bottom - dockRect.bottom),
      leftOffset: Math.round(dockRect.left - previewBodyRect.left),
      expectedInset,
    };
  });

  expect(Math.abs(previewModeMetrics.leftOffset - previewModeMetrics.expectedInset)).toBeLessThanOrEqual(2);
  expect(Math.abs(previewModeMetrics.bottomOffset - previewModeMetrics.expectedInset)).toBeLessThanOrEqual(2);
});

test('keeps the clicked parent section active in the outline after navigation settles', async ({ page }) => {
  await openFile(page, 'showcase.md');
  await page.locator('#outlineToggle').click();
  await expect(page.locator('#outlinePanel')).toBeVisible();

  await page.locator('#outlineNav .outline-item', { hasText: 'Embedded Diagram Files' }).click();

  await expect.poll(async () => page.locator('#previewContent h2', { hasText: 'Embedded Diagram Files' }).evaluate((heading) => {
    const container = document.getElementById('previewContainer');
    const containerRect = container.getBoundingClientRect();
    const headingRect = heading.getBoundingClientRect();
    return Math.abs(headingRect.top - containerRect.top);
  })).toBeLessThan(100);
  await expect(page.locator('#outlineNav .outline-item.active').first()).toHaveText('Embedded Diagram Files');
  await expect(page.locator('#previewContent .excalidraw-embed').first()).toBeVisible();
  await expect.poll(async () => (
    page.locator('#outlineNav .outline-item.active').first().textContent()
  )).toBe('Embedded Diagram Files');
});

test('keeps the outline open on desktop after selecting a section', async ({ page }) => {
  await openFile(page, 'README.md');
  await replaceEditorContent(page, OUTLINE_TEST_DOCUMENT);
  await expect(page.locator('#previewContent')).toContainText('My Vault');

  await page.locator('#outlineToggle').click();
  await expect(page.locator('#outlinePanel')).toBeVisible();

  await page.locator('#outlineNav .outline-item', { hasText: 'Links' }).click();

  await expect(page.locator('#outlinePanel')).toBeVisible();
});

test('renders frontmatter as metadata while keeping outline navigation aligned', async ({ page }) => {
  await openFile(page, 'README.md');
  await replaceEditorContent(page, FRONTMATTER_OUTLINE_DOCUMENT);

  const frontmatterBlock = page.locator('#previewContent .frontmatter-block');
  await expect(frontmatterBlock).toBeVisible();
  await expect(frontmatterBlock).toContainText('Properties');
  await expect(frontmatterBlock).toContainText('Frontmatter test');

  await page.locator('#outlineToggle').click();
  await expect(page.locator('#outlinePanel')).toBeVisible();
  await expect(page.locator('#outlineNav')).toContainText('My Vault');
  await expect(page.locator('#outlineNav')).toContainText('Links');

  await page.locator('#outlineNav .outline-item', { hasText: 'Links' }).click();

  await expect.poll(async () => getPreviewHeadingOffset(page, 13), { timeout: 15000 }).toBeLessThan(80);
  await expect(page.locator('#outlineNav .outline-item.active').first()).toHaveText('Links');
});

test('keeps in-document anchor clicks inside the current preview without changing the file route', async ({ page }) => {
  await openFile(page, 'README.md');
  await replaceEditorContent(page, FRAGMENT_LINK_DOCUMENT);
  await expect(page.locator('#previewContent a[href="#section-a"]')).toBeVisible();

  await expect(page).toHaveURL(/#file=README\.md$/);
  await page.locator('#previewContent a[href="#section-a"]').click();

  await expect(page).toHaveURL(/#file=README\.md$/);
  expect(page.context().pages()).toHaveLength(1);
  await expect(page.locator('#tabLockOverlay')).toBeHidden();

  await expect.poll(async () => {
    const heading = page.locator('#previewContent h2#section-a');
    return heading.evaluate((element) => {
      const container = document.getElementById('previewContainer');
      const containerRect = container.getBoundingClientRect();
      const headingRect = element.getBoundingClientRect();
      return Math.abs(headingRect.top - containerRect.top);
    });
  }).toBeLessThan(220);
});

test('copies and restores file-plus-anchor deep links from preview headings', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openFile(page, 'README.md');
  await replaceEditorContent(page, FRAGMENT_LINK_DOCUMENT);

  const heading = page.locator('#previewContent h2#section-a');
  const foldButton = heading.locator('.preview-heading-fold-button');
  const headingLinkButton = heading.locator('.preview-heading-link-button');
  await page.mouse.move(0, 0);
  await expect(headingLinkButton).toHaveCSS('opacity', '0');
  await heading.hover();
  await expect(headingLinkButton).toHaveCSS('opacity', '1');
  await page.mouse.move(0, 0);
  await foldButton.focus();
  await foldButton.press('Tab');
  await expect(headingLinkButton).toBeFocused();
  await expect(headingLinkButton).toHaveCSS('opacity', '1');
  await headingLinkButton.press('Enter');


  const expectedUrl = new URL(page.url());
  expect(expectedUrl.searchParams.get('vault')).toBeTruthy();
  expectedUrl.hash = 'file=README.md&anchor=section-a';
  await expect.poll(async () => (
    page.evaluate(() => navigator.clipboard.readText())
  )).toBe(expectedUrl.toString());

  await page.goto(await page.evaluate(() => navigator.clipboard.readText()));
  await expect(page).toHaveURL(/#file=README\.md&anchor=section-a$/);
  await expect(page.locator('#tabLockOverlay')).toBeHidden();
  await expect(page.locator('#previewContent h2#section-a')).toBeVisible();

  await expect.poll(async () => {
    const heading = page.locator('#previewContent h2#section-a');
    return heading.evaluate((element) => {
      const container = document.getElementById('previewContainer');
      const containerRect = container.getBoundingClientRect();
      const headingRect = element.getBoundingClientRect();
      return Math.abs(headingRect.top - containerRect.top);
    });
  }).toBeLessThan(220);
});

test('restores a file-plus-anchor route on the first page load', async ({ page }) => {
  await writeVaultFileAndResetCollab(page, {
    content: FRAGMENT_LINK_DOCUMENT,
    path: 'README.md',
  });

  await page.goto('/#file=README.md&anchor=section-a');
  await expect(page).toHaveURL(/#file=README\.md&anchor=section-a$/);
  await expect(page.locator('#tabLockOverlay')).toBeHidden();
  await expect(page.locator('#previewContent h2#section-a')).toBeVisible();

  await expect.poll(async () => {
    const heading = page.locator('#previewContent h2#section-a');
    return heading.evaluate((element) => {
      const container = document.getElementById('previewContainer');
      const containerRect = container.getBoundingClientRect();
      const headingRect = element.getBoundingClientRect();
      return Math.abs(headingRect.top - containerRect.top);
    });
  }).toBeLessThan(220);

  const editorHeadingOffset = await page.locator('.cm-line', { hasText: '## Section A' }).first().evaluate((line) => {
    const scroller = document.querySelector('.cm-scroller');
    const scrollerRect = scroller.getBoundingClientRect();
    const lineRect = line.getBoundingClientRect();
    return Math.abs(lineRect.top - scrollerRect.top);
  });

  expect(editorHeadingOffset).toBeLessThan(220);
});

test('copies and restores duplicate nested heading links using contextual anchors', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openFile(page, 'README.md');
  await replaceEditorContent(page, DUPLICATE_SUBHEADING_DOCUMENT);

  const heading = page.locator('#previewContent h4#approach-b-pros');
  await heading.hover();
  const headingLinkButton = heading.locator('.preview-heading-link-button');
  await expect(headingLinkButton).toBeVisible();
  await headingLinkButton.click();


  const expectedUrl = new URL(page.url());
  expect(expectedUrl.searchParams.get('vault')).toBeTruthy();
  expectedUrl.hash = 'file=README.md&anchor=approach-b-pros';
  await expect.poll(async () => (
    page.evaluate(() => navigator.clipboard.readText())
  )).toBe(expectedUrl.toString());

  await page.goto(await page.evaluate(() => navigator.clipboard.readText()));
  await expect(page).toHaveURL(/#file=README\.md&anchor=approach-b-pros$/);
  await expect(page.locator('#previewContent h4#approach-b-pros')).toBeVisible();

  await expect.poll(async () => {
    const heading = page.locator('#previewContent h4#approach-b-pros');
    return heading.evaluate((element) => {
      const container = document.getElementById('previewContainer');
      const containerRect = container.getBoundingClientRect();
      const headingRect = element.getBoundingClientRect();
      return Math.abs(headingRect.top - containerRect.top);
    });
  }).toBeLessThan(320);
});

test('wraps and filters long outline headings and navigates by keyboard', async ({ page }) => {
  const prefix = 'How to prepare for a shared workspace review with the entire team';
  const target = `${prefix} in September`;
  const identifier = 'workspaceConfiguration'.repeat(5);
  await openFile(page, 'README.md');
  await replaceEditorContent(page, [
    '# Calendar', `## ${prefix} in August`, `## ${target}`, `###### ${identifier}`, '### Using `<template>`',
  ].join('\n\n'));
  await expect(page.locator('#previewContent h6')).toHaveText(identifier);

  const toggle = page.locator('#outlineToggle');
  await toggle.focus();
  await page.keyboard.press('Enter');
  const search = page.getByRole('button', { name: 'Search headings' });
  await expect(search).toBeFocused();
  await expect(search).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Enter');
  const filter = page.getByRole('searchbox', { name: 'Filter headings' });
  await expect(filter).toBeFocused();
  const items = page.locator('#outlineNav .outline-item:visible');
  await expect(items).toHaveText(['Calendar', `${prefix} in August`, target, identifier, 'Using <template>']);
  for (const index of [2, 3]) {
    expect(await items.nth(index).evaluate((item) => (
      item.scrollWidth <= item.clientWidth && item.scrollHeight <= item.clientHeight
      && item.clientHeight > 2 * parseFloat(getComputedStyle(item).lineHeight)
    ))).toBe(true);
  }

  await filter.fill('October');
  await expect(page.locator('#outlineEmpty')).toHaveText('No matching headings');
  await filter.fill('SEPTEMBER');
  await expect(items).toHaveText([target]);
  await filter.press('Enter');
  await expect(items).toHaveAttribute('aria-current', 'location');
  await filter.press('Escape');
  await expect(items).toHaveCount(5);
  await filter.press('Escape');
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
});

test('keeps the outline scroll position when opening and closing an empty search', async ({ page }) => {
  const content = Array.from({ length: 100 }, (_, index) => `## Section ${index}`).join('\n\n');
  await writeVaultFileAndResetCollab(page, { content, path: 'scroll-outline.md' });
  await openFile(page, 'scroll-outline.md', { waitFor: 'preview' });
  await page.locator('#outlineToggle').click();
  const nav = page.locator('#outlineNav');
  await expect(nav.locator('.outline-item')).toHaveCount(100);
  await nav.evaluate((element) => { element.scrollTop = 1000; });
  const search = page.locator('#outlineSearch');
  await search.click();
  await expect(page.locator('#outlineFilter')).toBeFocused();
  await page.locator('#previewContainer').evaluate((preview) => {
    preview.dispatchEvent(new Event('scroll'));
    return new Promise(requestAnimationFrame);
  });
  await expect(nav).toHaveJSProperty('scrollTop', 1000);
  await search.click();
  await expect(nav).toHaveJSProperty('scrollTop', 1000);
});

test('distinguishes repeated outline matches without searching their parent labels', async ({ page }) => {
  const content = '# Guide\n\n## Setup\n\n## Server\n\n#### Setup\n\n#### Setup';
  await writeVaultFileAndResetCollab(page, { content, path: 'setup.md' });
  await openFile(page, 'setup.md', { waitFor: 'preview' });
  await page.locator('#outlineToggle').click();
  const items = page.locator('#outlineNav .outline-item:visible');
  const positions = () => items.evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().x));
  await expect(items).toHaveCount(5);
  const before = await positions();
  await page.locator('#outlineSearch').click();
  const filter = page.locator('#outlineFilter');
  await filter.fill('setup');
  await expect(items).toHaveCount(3);
  expect(await positions()).toEqual([before[1], before[3], before[4]]);
  await expect(page.locator('.outline-context:visible')).toHaveText(['Guide · Line 3', 'Server · Line 7', 'Server · Line 9']);
  await filter.fill('server');
  await expect(items).toHaveText(['Server']);
  await page.locator('#outlineSearch').click();
  await expect(items).toHaveCount(5);
  await expect(page.locator('.outline-context:visible')).toHaveCount(0);
});

test('folds nested outline sections without hiding search matches or changing the document', async ({ page }) => {
  const content = '# Plan\n\n## Research\n\n### Design\n\n##### Interviews\n\n### Review\n\n## Delivery';
  await writeVaultFileAndResetCollab(page, { content, path: 'sections.md' });
  await openFile(page, 'sections.md', { waitFor: 'preview' });
  await page.locator('#outlineToggle').click();
  const fold = (name) => page.getByRole('button', { name: `Subheadings of ${name}`, exact: true });
  const items = page.locator('#outlineNav .outline-item:visible');
  await expect(items).toHaveCount(6);
  const positions = await items.evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().x));
  expect(positions[3] - positions[2]).toBe(positions[1] - positions[0]);
  expect(positions[1]).toBeGreaterThan(positions[0]);
  const icon = page.locator('#outlineFoldAll path');
  const collapsePath = await icon.getAttribute('d');
  await page.getByRole('button', { name: 'Collapse all headings' }).click();
  await expect(items).toHaveText(['Plan']);
  await expect(icon).not.toHaveAttribute('d', collapsePath);
  await page.getByRole('button', { name: 'Expand all headings' }).click();
  await expect(icon).toHaveAttribute('d', collapsePath);
  await expect(items).toHaveCount(6);
  await fold('Design').press('Enter');
  await expect(fold('Design')).toHaveAttribute('aria-expanded', 'false');
  await fold('Research').click();
  await expect(items).toHaveText(['Plan', 'Research', 'Delivery']);
  await expect(page.locator('#previewContent h5')).toBeVisible();
  const filter = page.locator('#outlineFilter');
  await page.locator('#outlineSearch').click();
  await filter.fill('views');
  await expect(items).toHaveText(['Interviews']);
  await filter.press('Enter');
  await expect(items).toHaveAttribute('aria-current', 'location');
  await filter.press('Escape');
  await expect(items).toHaveText(['Plan', 'Research', 'Delivery']);
  await fold('Research').click();
  await expect(items).toHaveText(['Plan', 'Research', 'Design', 'Review', 'Delivery']);
  await fold('Design').click();
  await expect(items).toHaveCount(6);
});

test('pins and resizes Outline without covering Split, and restores preferences after narrow layouts', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 840 });
  await openFile(page, 'README.md', { waitFor: 'preview' });
  const panel = page.locator('#outlinePanel');
  const toggle = page.locator('#outlineToggle');
  const pin = panel.getByRole('button', { name: 'Pin outline' });
  const handle = panel.getByRole('separator');
  await toggle.click();
  await pin.click();
  await expect(pin).toHaveAttribute('aria-pressed', 'true');
  await handle.press('Home');
  await handle.press('ArrowLeft');
  await expect(handle).toHaveAttribute('aria-valuenow', '256');
  const grip = await handle.boundingBox();
  await page.mouse.move(grip.x + 3, grip.y + 60);
  await page.mouse.down();
  await page.mouse.move(grip.x - 61, grip.y + 60);
  await page.mouse.up();
  await expect(handle).toHaveAttribute('aria-valuenow', '320');
  await page.locator('#editorPane .cm-content').click();
  await expect(panel).toBeVisible();
  const preview = await page.locator('#previewContainer').boundingBox();
  expect(preview.x + preview.width).toBeLessThanOrEqual((await panel.boundingBox()).x);
  await page.reload();
  await expect(page.locator('#previewContent h1').first()).toBeVisible();
  await toggle.click();
  await expect(pin).toHaveAttribute('aria-pressed', 'true');
  await expect(handle).toHaveAttribute('aria-valuenow', '320');
  await page.setViewportSize({ width: 780, height: 840 });
  await expect(pin).toBeHidden();
  await expect(panel).not.toHaveClass(/is-pinned/);
  await page.setViewportSize({ width: 1440, height: 840 });
  await expect(pin).toHaveAttribute('aria-pressed', 'true');
  await expect(handle).toHaveAttribute('aria-valuenow', '320');
  await pin.click();
  await page.locator('#editorPane .cm-content').click();
  await expect(panel).toBeHidden();
});

test('shares Markdown content width between desktop Read and Split modes', async ({ page }) => {
  await page.setViewportSize({ width: 2200, height: 900 });
  const text = 'Long lines should fill the selected reading width. '.repeat(16);
  await writeVaultFileAndResetCollab(page, {
    path: 'reading-width.md',
    content: `---\ntitle: Reading width\n---\n\n${text}\n\n- ${text}\n\n1. ${text}`,
  });
  await openFile(page, 'reading-width.md');
  const toggle = page.getByRole('button', { name: 'Content width' });
  const menu = page.getByRole('group', { name: 'Content width' });
  const content = page.locator('#previewContent');
  const expectTextToFillWidth = async () => {
    const paragraph = await content.locator('p').first().boundingBox();
    expect(paragraph.width).toBeGreaterThan(1100);
    for (const selector of ['ul > li', 'ol > li', '.frontmatter-block']) {
      const block = await content.locator(selector).first().boundingBox();
      expect(block.x + block.width, selector).toBeCloseTo(paragraph.x + paragraph.width, 0);
    }
  };
  await page.locator('.view-btn[data-view="preview"]').click();
  await expect(content).toHaveCSS('max-width', '768px');
  await toggle.click();
  await expect(menu.getByRole('button', { name: 'Default' })).toHaveAttribute('aria-pressed', 'true');
  await menu.getByRole('button', { name: 'Wide' }).press('Enter');
  await expect(menu).toBeHidden();
  await expect(toggle).toBeFocused();
  await expect(content).toHaveCSS('width', '1200px');
  await expectTextToFillWidth();
  await toggle.click();
  await menu.getByRole('button', { name: 'Full' }).click();
  await expect.poll(async () => (await content.boundingBox()).width).toBeGreaterThan(1200);
  await expectTextToFillWidth();
  await page.reload();
  await expect(toggle).toBeVisible();
  await expect(content).toHaveCSS('max-width', '100%');
  await toggle.click();
  await expect(menu.getByRole('button', { name: 'Full' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await page.locator('.view-btn[data-view="split"]').click();
  await expect(toggle).toBeVisible();
  await expect(content).toHaveCSS('max-width', '100%');
  await page.locator('#resizer').press('Home');
  await expect.poll(async () => (await content.boundingBox()).width).toBeGreaterThan(1200);
  await expectTextToFillWidth();
  await toggle.click();
  await menu.getByRole('button', { name: 'Default' }).click();
  await expect(content).toHaveCSS('max-width', '700px');
  await toggle.click();
  await menu.getByRole('button', { name: 'Wide' }).click();
  await expect(content).toHaveCSS('width', '1200px');
  await expectTextToFillWidth();
  await page.locator('#resizer').press('End');
  await expect.poll(async () => (await content.boundingBox()).width).toBeLessThan(700);
  await page.setViewportSize({ width: 1000, height: 900 });
  await expect(toggle).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#outlineToggle')).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 2200, height: 900 });
  await page.locator('.view-btn[data-view="preview"]').click();
  await expect(content).toHaveCSS('width', '1200px');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(toggle).toBeHidden();
  await expect(content).toHaveCSS('max-width', '768px');
});

test('preserves the reading position when text wraps beside the outline', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1100, height: 640 });
  const content = Array.from({ length: 20 }, (_, i) => (
    `## Section ${i}\n\n${'Write down the key decisions from the project review. '.repeat(5)}`
  )).join('\n\n');
  await writeVaultFileAndResetCollab(page, { content, path: 'outline-position.md' });
  await openFile(page, 'outline-position.md');
  await page.locator('.view-btn[data-view="preview"]').click();
  const heading = page.locator('#previewContent h2').nth(10);
  const offset = () => heading.evaluate((el) => (
    el.getBoundingClientRect().top - el.closest('#previewContainer').getBoundingClientRect().top
  ));
  await heading.evaluate((el) => {
    const container = el.closest('#previewContainer');
    container.scrollTop += el.getBoundingClientRect().top - container.getBoundingClientRect().top - 8;
  });
  await expect.poll(offset).toBeCloseTo(8, 0);
  await page.locator('#outlineToggle').click();
  const panel = await page.locator('#outlinePanel').boundingBox();
  const text = await page.locator('#previewContent').boundingBox();
  expect(text.x + text.width).toBeLessThanOrEqual(panel.x);
  expect(Math.abs(await offset() - 8)).toBeLessThanOrEqual(2);
  await page.getByRole('button', { name: 'Pin outline' }).click();
  await page.getByRole('separator', { name: 'Resize outline' }).press('End');
  expect(Math.abs(await offset() - 8)).toBeLessThanOrEqual(2);
  await page.locator('#outlineClose').click();
  expect(Math.abs(await offset() - 8)).toBeLessThanOrEqual(2);
  await page.getByRole('button', { name: 'Content width' }).click();
  await page.locator('#previewWidth').getByRole('button', { name: 'Full' }).click();
  expect(Math.abs(await offset() - 8)).toBeLessThanOrEqual(2);
});

test('keeps the preview container width stable when the outline opens in preview mode', async ({ page }) => {
  await openFile(page, 'README.md');
  await replaceEditorContent(page, OUTLINE_TEST_DOCUMENT);
  await expect(page.locator('#previewContent')).toContainText('My Vault');

  await page.locator('.view-btn[data-view="preview"]').click();
  await expect(page.locator('#editorLayout')).toHaveAttribute('data-view', 'preview');

  const widthBefore = await page.locator('#previewContainer').evaluate((element) => element.clientWidth);

  await page.locator('#outlineToggle').click();
  await expect(page.locator('#outlinePanel')).toBeVisible();

  const widthAfter = await page.locator('#previewContainer').evaluate((element) => element.clientWidth);

  expect(Math.abs(widthAfter - widthBefore)).toBeLessThanOrEqual(1);
});

test('keeps the preview container width stable when the outline opens in split mode', async ({ page }) => {
  await openFile(page, 'README.md');
  await replaceEditorContent(page, OUTLINE_TEST_DOCUMENT);
  await expect(page.locator('#previewContent')).toContainText('My Vault');
  await expect(page.locator('#editorLayout')).toHaveAttribute('data-view', 'split');

  const widthBefore = await page.locator('#previewContainer').evaluate((element) => element.clientWidth);

  await page.locator('#outlineToggle').click();
  await expect(page.locator('#outlinePanel')).toBeVisible();

  const widthAfter = await page.locator('#previewContainer').evaluate((element) => element.clientWidth);

  expect(Math.abs(widthAfter - widthBefore)).toBeLessThanOrEqual(1);
});

test('keeps the editor interactive while heavy preview initializes', async ({ page }) => {
  test.slow();

  await openSampleFull(page);

  const editor = page.locator('.cm-content').first();
  await editor.click();
  await page.keyboard.insertText(' ');
  await page.keyboard.press('Backspace');
});

test('can reverse scroll direction in both panes of a narrow split view', async ({ page }) => {
  await page.setViewportSize({ width: 773, height: 1215 });
  await openSampleFull(page);
  await waitForHeavyPreviewContent(page);

  for (const selector of ['.cm-scroller', '#previewContainer']) {
    const pane = page.locator(selector);
    await pane.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect.poll(() => page.locator('#previewContent').getAttribute('data-render-phase')).toBe('ready');
    const bounds = await pane.boundingBox();
    await page.mouse.move(bounds.x + 8, bounds.y + bounds.height / 2);
    // Pending sync and diagram layout can still move the pane after render readiness.
    const settledTop = () => pane.evaluate(async (element) => {
      let top = element.scrollTop;
      let stableFrames = 0;
      for (let frame = 0; frame < 120; frame += 1) {
        await new Promise(requestAnimationFrame);
        stableFrames = element.scrollTop === top ? stableFrames + 1 : 0;
        top = element.scrollTop;
        if (stableFrames === 3) return top;
      }
      throw new Error(`Scroll did not settle in 120 frames. Last scrollTop was ${top}.`);
    });
    const beforeUp = await settledTop();
    await page.mouse.wheel(0, -700);
    await expect.poll(settledTop).toBeLessThan(beforeUp - 100);
    const beforeDown = await settledTop();
    await page.mouse.wheel(0, 350);
    await expect.poll(settledTop).toBeGreaterThan(beforeDown + 100);
  }
});

test('progressively hydrates heavy preview instead of rendering all embeds at once', async ({ page }) => {
  test.slow();

  await openSampleFull(page);
  await waitForHeavyPreviewContent(page);

  const counts = await getHeavyPreviewCounts(page);
  expect(counts.mermaidShells + counts.mermaidSvgs).toBeGreaterThan(0);
  expect(counts.excalidrawPlaceholders + counts.excalidrawIframes).toBeGreaterThan(0);
  expect(counts.mermaidSvgs).toBeLessThan(1431);
  expect(counts.excalidrawIframes).toBeLessThan(159);
});

test('hydrates more mermaid and excalidraw content as the heavy preview scrolls', async ({ page }) => {
  test.slow();

  await openSampleFull(page);
  await waitForHeavyPreviewContent(page);

  const before = await getHeavyPreviewCounts(page);

  await page.locator('#previewContainer').evaluate((element) => {
    element.scrollTop = element.scrollHeight * 0.5;
  });

  let middle = before;
  await expect.poll(async () => {
    const counts = await getHeavyPreviewCounts(page);
    middle = counts;
    return counts.mermaidSvgs > before.mermaidSvgs
      || counts.excalidrawIframes > before.excalidrawIframes
      || counts.scrollHeight > before.scrollHeight;
  }, { timeout: 60000 }).toBeTruthy();

  await page.locator('#previewContainer').evaluate((element) => {
    element.scrollTop = element.scrollHeight * 0.85;
  });

  let after = middle;
  await expect.poll(async () => {
    const counts = await getHeavyPreviewCounts(page);
    after = counts;
    return counts.mermaidSvgs > middle.mermaidSvgs
      || counts.excalidrawIframes > middle.excalidrawIframes
      || counts.scrollHeight > middle.scrollHeight;
  }, { timeout: 60000 }).toBeTruthy();
  const mermaidIncreased = middle.mermaidSvgs > before.mermaidSvgs || after.mermaidSvgs > middle.mermaidSvgs;
  const excalidrawIncreased = middle.excalidrawIframes > before.excalidrawIframes || after.excalidrawIframes > middle.excalidrawIframes;
  const layoutExpanded = middle.scrollHeight > before.scrollHeight || after.scrollHeight > middle.scrollHeight;

  expect(mermaidIncreased || excalidrawIncreased || layoutExpanded).toBeTruthy();
});

test('defers heavy preview hydration while the editor is actively scrolling', async ({ page }) => {
  test.slow();

  await openSampleFull(page);
  await waitForHeavyPreviewContent(page);
  const preview = page.locator('#previewContent');
  await expect(preview).toHaveAttribute('data-render-phase', 'ready', { timeout: 60000 });

  const before = await getHeavyPreviewCounts(page);

  await page.locator('.cm-scroller').evaluate((scroller) => {
    window.__previewNavigationScrollPromise = new Promise((resolve) => {
      let steps = 0;
      const timer = window.setInterval(() => {
        scroller.scrollTop += 320;
        steps += 1;
        if (steps >= 4) {
          window.clearInterval(timer);
          resolve();
        }
      }, 20);
    });
  });

  await page.waitForTimeout(40);

  const during = await getHeavyPreviewCounts(page);
  expect(during.mermaidSvgs - before.mermaidSvgs).toBeLessThanOrEqual(1);
  expect(during.excalidrawIframes - before.excalidrawIframes).toBeLessThanOrEqual(1);

  await page.evaluate(() => window.__previewNavigationScrollPromise);
  await page.waitForTimeout(500);
  await expect(preview).toHaveAttribute('data-render-phase', 'ready', { timeout: 60000 });

  const after = await getHeavyPreviewCounts(page);
  expect(after.mermaidSvgs).toBeGreaterThanOrEqual(0);
  expect(after.excalidrawIframes).toBeGreaterThanOrEqual(0);
});

test('keeps editor, preview, and outline aligned in heavy documents after lazy hydration changes layout', async ({ page }) => {
  test.slow();

  await openSampleFull(page);
  await page.locator('#outlineToggle').click();

  const outlineItems = page.locator('#outlineNav .outline-item[data-source-line]');
  await expect.poll(async () => (
    outlineItems.count()
  ), { timeout: 60000 }).toBeGreaterThan(0);

  const outlineItemCount = await outlineItems.count();
  const targetIndex = outlineItemCount >= 3 ? outlineItemCount - 3 : outlineItemCount - 1;
  const targetOutlineItem = outlineItems.nth(targetIndex);
  await expect(targetOutlineItem).toBeVisible({ timeout: 60000 });

  const targetLine = Number.parseInt(await targetOutlineItem.getAttribute('data-source-line') || '', 10);
  expect(Number.isFinite(targetLine)).toBeTruthy();

  await targetOutlineItem.click();

  await expect.poll(async () => {
    const lineNumbers = await getVisibleEditorLineNumbers(page);
    return lineNumbers.includes(targetLine);
  }, { timeout: 60000 }).toBeTruthy();

  await expect.poll(async () => (
    getPreviewHeadingOffset(page, targetLine)
  ), { timeout: 60000 }).toBeLessThan(260);
});

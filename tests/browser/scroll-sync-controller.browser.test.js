import { expect, it, vi } from 'vitest';

import { compilePreviewDocument } from '../../src/client/application/preview-render-compiler.js';
import { ScrollSyncController } from '../../src/client/presentation/scroll-sync-controller.js';

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(resolve));
}

it('lets real input take over while layout realignment is synchronizing the other pane', () => {
  const preview = document.createElement('div');
  const editor = document.createElement('div');
  for (const element of [preview, editor]) {
    element.style.cssText = 'height: 100px; overflow: auto;';
    element.innerHTML = '<div data-source-line="1" data-source-line-end="100" style="height: 2000px"></div>';
    document.body.append(element);
  }
  const controller = new ScrollSyncController({
    getEditorLineNumber: () => 30,
    previewContainer: preview,
    previewElement: preview,
    scrollEditorToLine: () => { editor.scrollTop = 400; },
  });
  controller.initialize();
  controller.attachEditorScroller(editor);
  try {
    for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
      preview.scrollTop = 500;
      controller.syncEditorToPreview();
      controller.scheduleSync(preview, editor);
      editor.dispatchEvent(new Event(type));
      editor.scrollTop = 600;
      controller.realignAfterLayoutChange();
      expect(editor.scrollTop).toBe(600);
      expect(controller.lastInteractionSource).toBe('editor');
      expect(controller.pendingSync).toBeNull();
      controller.handlePreviewScroll();
      expect(controller.pendingSync).toBeNull();

      // Input in the preview must also take over immediately while it is locked.
      preview.dispatchEvent(new Event(type));
      preview.scrollTop = 700;
      controller.realignAfterLayoutChange();
      expect(preview.scrollTop).toBe(700);
      expect(editor.scrollTop).toBe(400);
      expect(controller.lastInteractionSource).toBe('preview');
    }
  } finally {
    controller.destroy();
    preview.remove();
    editor.remove();
  }
});

it('keeps task activation separate from scrolling over the same checkbox', () => {
  const editor = document.createElement('div');
  const preview = document.createElement('div');
  preview.innerHTML = compilePreviewDocument({ markdownText: '- [ ] Review' }).html;
  const checkbox = preview.querySelector('input');
  const controller = new ScrollSyncController({ previewContainer: preview, previewElement: preview });
  controller.initialize();
  controller.attachEditorScroller(editor);
  try {
    editor.dispatchEvent(new Event('wheel'));
    checkbox.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    checkbox.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    checkbox.dispatchEvent(new Event('touchstart', { bubbles: true }));
    expect(controller.lastInteractionSource).toBe('editor');
    preview.dispatchEvent(new Event('scroll'));
    expect(controller.lastInteractionSource).toBe('preview');

    editor.dispatchEvent(new Event('wheel'));
    checkbox.dispatchEvent(new Event('wheel', { bubbles: true }));
    expect(controller.lastInteractionSource).toBe('preview');
  } finally {
    controller.destroy();
  }
});

it('does not feed a delayed editor layout scroll back into the preview', async () => {
  const preview = document.createElement('div');
  const editor = document.createElement('div');
  for (const element of [preview, editor]) {
    element.style.cssText = 'height: 100px; overflow: auto;';
    element.innerHTML = '<div data-source-line="1" data-source-line-end="100" style="height: 2000px"></div>';
    document.body.append(element);
  }
  preview.scrollTop = 500;
  await nextFrame();
  const controller = new ScrollSyncController({
    getEditorLineNumber: () => 1,
    previewContainer: preview,
    previewElement: preview,
    scrollEditorToLine: () => {
      // Reproduce CodeMirror measuring wrapped lines in the next animation frame.
      requestAnimationFrame(() => { editor.scrollTop = 400; });
    },
  });
  controller.initialize();
  controller.attachEditorScroller(editor);
  try {
    controller.syncEditorToPreview();
    for (let frame = 0; frame < 5; frame += 1) await nextFrame();
    expect(editor.scrollTop).toBe(400);
    expect(preview.scrollTop).toBe(500);
    expect(controller.lastInteractionSource).toBe('preview');
    expect(controller.scrollUnlockFrames.size).toBe(0);

    // Once layout settles, scrolling the other pane must work normally.
    editor.scrollTop = 600;
    for (let frame = 0; frame < 4; frame += 1) await nextFrame();
    expect(controller.lastInteractionSource).toBe('editor');
    expect(preview.scrollTop).toBe(0);
  } finally {
    controller.destroy();
    preview.remove();
    editor.remove();
  }
});

it('keeps the pane receiving input in control after delayed layout scrolling', async () => {
  const preview = document.createElement('div');
  const editor = document.createElement('div');
  for (const element of [preview, editor]) {
    element.style.cssText = 'height: 100px; overflow: auto;';
    element.innerHTML = '<div data-source-line="1" data-source-line-end="100" style="height: 2000px"></div>';
    document.body.append(element);
  }
  preview.scrollTop = 500;
  await nextFrame();
  const controller = new ScrollSyncController({
    getEditorLineNumber: () => 1,
    previewContainer: preview,
    previewElement: preview,
    scrollEditorToLine: () => {
      // Reproduce a layout adjustment after the temporary scroll lock has expired.
      void (async () => {
        for (let frame = 0; frame < 6; frame += 1) await nextFrame();
        editor.scrollTop = 400;
      })();
    },
  });
  controller.initialize();
  controller.attachEditorScroller(editor);
  try {
    // WebKit scrolls on synthetic wheel events. Keep the test's explicit offsets.
    const wheel = new WheelEvent('wheel', { cancelable: true, deltaY: 100 });
    wheel.preventDefault();
    preview.dispatchEvent(wheel);
    controller.syncEditorToPreview();
    for (let frame = 0; frame < 12; frame += 1) await nextFrame();
    expect(editor.scrollTop).toBe(400);
    expect(preview.scrollTop).toBe(500);
    expect(controller.lastInteractionSource).toBe('preview');
    expect(controller.scrollUnlockFrames.size).toBe(0);

    // Once layout settles, scrolling the other pane must work normally.
    editor.dispatchEvent(wheel);
    editor.scrollTop = 600;
    for (let frame = 0; frame < 4; frame += 1) await nextFrame();
    expect(controller.lastInteractionSource).toBe('editor');
    expect(preview.scrollTop).toBe(0);

    // Late preview hydration must not move the editor after input transfers control.
    preview.scrollTop = 700;
    for (let frame = 0; frame < 6; frame += 1) await nextFrame();
    expect(editor.scrollTop).toBe(600);
    expect(controller.lastInteractionSource).toBe('editor');
  } finally {
    controller.destroy();
    preview.remove();
    editor.remove();
  }
});

it('defers top-of-note measurements until scrolling needs a line mapping', () => {
  const preview = document.createElement('div');
  preview.innerHTML = '<p data-source-line="1">First</p><p data-source-line="3">Second</p>';
  const controller = new ScrollSyncController({ previewContainer: preview, previewElement: preview });
  controller.attachEditorScroller(document.createElement('div'));
  const measure = vi.spyOn(controller, 'buildPreviewBlocks');
  const onReady = vi.fn();
  try {
    controller.warmPreviewBlocks({ onReady });
    expect(onReady).toHaveBeenCalledOnce();
    expect(controller.getPreviewScrollTopForEditorLine()).toBe(0);
    expect(measure).not.toHaveBeenCalled();
    controller.getEditorLineNumberForPreviewScroll();
    expect(measure).toHaveBeenCalledOnce();
    controller.invalidatePreviewBlocks();
    controller.lastInteractionSource = 'preview';
    controller.warmPreviewBlocks();
    expect(measure).toHaveBeenCalledTimes(2);
  } finally {
    controller.destroy();
  }
});

it('maps Markdown blocks without treating SVG source lines as document lines', () => {
  const preview = document.createElement('div');
  preview.innerHTML = `
    <h1 data-source-line="1" data-source-line-end="1">Title</h1>
    <ul data-source-line="3" data-source-line-end="4">
      <li data-source-line="3" data-source-line-end="3">First</li>
      <li data-source-line="4" data-source-line-end="4">Second</li>
    </ul>
    <div data-source-line="20" data-source-line-end="30">
      <svg data-source-line="1"><g data-source-line="3"><text>Actor</text></g></svg>
    </div>`;
  document.body.append(preview);
  const controller = new ScrollSyncController({
    previewContainer: preview,
    previewElement: preview,
  });

  try {
    const listBounds = vi.spyOn(preview.querySelector('ul'), 'getBoundingClientRect');
    const blocks = controller.buildPreviewBlocks();
    expect(listBounds).not.toHaveBeenCalled();
    expect(blocks.map(({ element, start }) => [element.tagName, start])).toEqual([
      ['H1', 1], ['LI', 3], ['LI', 4], ['DIV', 20],
    ]);
    expect(controller.findBlockForLine(blocks, 3).block.element.tagName).toBe('LI');
    expect(controller.findBlockForLine(blocks, 25).block.start).toBe(20);
    const diagram = blocks.at(-1);
    expect(controller.findBlockForScrollTop(blocks, diagram.top + 1).block).toBe(diagram);
  } finally {
    controller.destroy();
    preview.remove();
  }
});


it('indexes scroll boundaries once per layout and keeps the first overlapping block', () => {
  const controller = new ScrollSyncController({ previewContainer: document.createElement('div') });
  const blocks = [
    { top: 0, height: 100, start: 3, end: 4 },
    { top: 20, height: 10, start: 7, end: 10 },
    { top: 40, height: 10, start: 12, end: 13 },
    { top: 120, height: 10, start: 15, end: 16 },
  ];
  const span = vi.spyOn(controller, 'getPreviewSpan');
  for (const [top, index] of [[-1, 0], [50, 0], [100, 2], [119, 2], [120, 3], [200, 3]]) {
    expect(controller.findBlockForScrollTop(blocks, top).index).toBe(index);
  }
  expect(span).toHaveBeenCalledTimes(blocks.length - 1);
  for (const [line, index] of [[1, 0], [6, 0], [7, 1], [10, 1], [15, 3], [20, 3]]) {
    expect(controller.findBlockForLine(blocks, line).index).toBe(index);
  }
  const nested = [{ ...blocks[0], height: 20, end: 14 }, ...blocks.slice(1)];
  expect(controller.findBlockForScrollTop(nested, 50).index).toBe(2);
  expect(controller.findBlockForLine(nested, 8).index).toBe(1);
  expect(controller.findBlockForLine(nested, 11).index).toBe(0);
});

it('refreshes scroll targets when a Markdown disclosure opens and closes', async () => {
  const preview = document.createElement('div');
  preview.style.cssText = 'height: 100px; overflow: auto;';
  preview.innerHTML = compilePreviewDocument({
    markdownText: '<details>\n<summary>Template</summary>\n\n## Hidden agenda\n\nTemplate body.\n\n</details>\n\n## Meeting',
  }).html;
  document.body.append(preview);
  const details = preview.querySelector('details');
  const controller = new ScrollSyncController({
    previewContainer: preview,
    previewElement: preview,
  });
  controller.initialize();

  function snapshot() {
    const blocks = controller.getPreviewBlocks();
    return {
      labels: blocks.map(({ element }) => element.textContent),
      meetingTop: blocks.find(({ element }) => element.textContent === 'Meeting').top,
    };
  }

  async function toggle(open) {
    const toggled = new Promise((resolve) => details.addEventListener('toggle', resolve, { once: true }));
    details.open = open;
    await toggled;
  }

  try {
    const collapsed = snapshot();
    expect(collapsed.labels).toEqual(['Template', 'Meeting']);

    await toggle(true);
    const expanded = snapshot();
    expect(expanded.labels).toEqual(['Template', 'Hidden agenda', 'Template body.', 'Meeting']);
    expect(expanded.meetingTop).toBeGreaterThan(collapsed.meetingTop);

    await toggle(false);
    expect(snapshot()).toEqual(collapsed);
  } finally {
    controller.destroy();
    preview.remove();
  }
});

it('maps a large preview on demand and reuses block geometry until layout changes', () => {
  const preview = document.createElement('div');
  preview.style.cssText = 'height: 100px; overflow: auto;';
  preview.innerHTML = `
    <div data-source-line="1" style="height: 200px"></div>
    <div data-source-line="21" style="height: 200px"></div>`;
  document.body.append(preview);
  const controller = new ScrollSyncController({ previewContainer: preview, previewElement: preview });
  controller.setLargeDocumentMode(true);
  try {
    preview.scrollTop = 200;
    expect(controller.getReadingLine()).toBe(21);
    const first = preview.firstElementChild;
    const measure = vi.spyOn(first, 'getBoundingClientRect');
    expect(controller.getEditorLineNumberForPreviewScroll()).toBe(21);
    expect(measure).not.toHaveBeenCalled();

    first.style.height = '400px';
    controller.invalidatePreviewBlocks();
    preview.scrollTop = 100;
    expect(controller.getReadingLine()).toBe(1);
    expect(measure).toHaveBeenCalledTimes(1);
  } finally {
    controller.destroy();
    preview.remove();
  }
});

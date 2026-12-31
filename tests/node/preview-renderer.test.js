import test from 'node:test';
import assert from 'node:assert/strict';

import { PreviewRenderer } from '../../src/client/application/preview-renderer.js';

function createPreviewElement() {
  return {
    addEventListener() {},
    removeEventListener() {},
    dataset: {},
    querySelectorAll: () => [],
  };
}

function createRenderer(t, visible) {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  globalThis.document = {
    body: { classList: { add() {}, contains: () => false, remove() {}, toggle() {} } },
  };
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
  };

  t.after(() => {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
  });
  return new PreviewRenderer({
    getContent: () => '# Hello',
    getFileList: () => [],
    getPreviewVisible: () => visible,
    getSourceFilePath: () => 'note.md',
    outlineController: { refresh() {} },
    previewElement: createPreviewElement(),
  });
}

test('PreviewRenderer skips compile while the preview pane is hidden', (t) => {
  const renderer = createRenderer(t, false);
  renderer.renderExecutor.ensureWorker = t.mock.fn();
  renderer.loadPreviewStyles = t.mock.fn(async () => {});
  renderer.preload();
  renderer.queueRender();

  assert.equal(renderer.renderExecutor.ensureWorker.mock.callCount(), 0);
  assert.equal(renderer.loadPreviewStyles.mock.callCount(), 0);
  assert.equal(renderer.previewRenderStale, true);
  assert.equal(renderer.pendingRenderVersion, 0);
});

test('preview startup warms styles and worker without compiling the document', (t) => {
  const renderer = createRenderer(t, true);
  renderer.renderExecutor.ensureWorker = t.mock.fn();
  renderer.loadPreviewStyles = t.mock.fn(async () => {});
  renderer.preload();

  assert.equal(renderer.renderExecutor.ensureWorker.mock.callCount(), 1);
  assert.equal(renderer.loadPreviewStyles.mock.callCount(), 1);
  assert.equal(renderer.pendingRenderVersion, 0);
});

test('only the first request per document skips debounce when edits supersede a render', async (t) => {
  const renderer = createRenderer(t, true);
  renderer._deferredPreviewStylesPromise = Promise.resolve();
  renderer.setPhase('shell');
  const requests = [];
  renderer.renderScheduler.queue = (request) => requests.push(request);
  const job = Promise.withResolvers();
  renderer.renderExecutor.compile = () => job.promise;

  renderer.queueRender();
  const first = renderer.render(requests[0].markdownText, requests[0].renderVersion);
  renderer.queueRender();
  job.resolve({});
  await first;
  renderer.queueRender();
  renderer.resetDocument();
  renderer.queueRender();

  assert.deepEqual(requests.map(({ initialRender }) => initialRender), [true, false, false, true]);
});

test('initial preview compiles alongside styles and waits for both before committing', async (t) => {
  const renderer = createRenderer(t, true);
  const styles = Promise.withResolvers();
  renderer._deferredPreviewStylesPromise = styles.promise;
  renderer.setPhase('shell');
  const result = { html: '<p>Hello</p>', stats: {} };
  renderer.renderExecutor.compile = t.mock.fn(async () => result);
  renderer.commitBaseRender = t.mock.fn();
  renderer.queueRender();
  assert.equal(renderer.renderExecutor.compile.mock.callCount(), 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(renderer.commitBaseRender.mock.callCount(), 0);
  styles.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(renderer.commitBaseRender.mock.calls[0].arguments, [result, 1]);
});

test('preview commits only restore scroll when the document was scrolled', (t) => {
  const renderer = createRenderer(t, true);
  const restored = [];
  let top = 0;
  renderer.previewContainer = {
    get scrollTop() { return top; },
    set scrollTop(value) { restored.push(value); },
  };
  renderer.applyFrontmatterState = () => {};
  renderer.ensureRenderHost = () => ({ querySelectorAll: () => [] });
  renderer.previewElement.children = [];
  renderer.commitBaseRender({ html: '<p>First</p>', stats: {} }, 1);
  assert.deepEqual(restored, []);
  top = 240;
  renderer.commitBaseRender({ html: '<p>Next</p>', stats: {} }, 2);
  assert.deepEqual(restored, [240]);
});

test('the loading shell measures only when replacing an existing document', (t) => {
  const renderer = createRenderer(t, true);
  let shell;
  const host = {
    append(child) { shell = child; },
    hasChildNodes: () => Boolean(shell),
    replaceChildren() { shell = null; },
    style: {},
  };
  globalThis.document.createElement = () => ({ style: {} });
  renderer.ensureRenderHost = () => host;
  renderer.normalizePreviewChildren = () => {};
  renderer.getReservedPreviewHeight = t.mock.fn(() => 900);

  renderer.beginDocumentLoad();
  assert.equal(renderer.getReservedPreviewHeight.mock.callCount(), 0);
  renderer.beginDocumentLoad();
  assert.equal(renderer.getReservedPreviewHeight.mock.callCount(), 1);
  assert.equal(shell.style.minHeight, '900px');
  assert.equal(host.style.minHeight, '900px');
});

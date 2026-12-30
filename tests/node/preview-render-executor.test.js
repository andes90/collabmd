import test from 'node:test';
import assert from 'node:assert/strict';

import { PreviewRenderExecutor } from '../../src/client/application/preview-render-executor.js';

function createFakeWorker() {
  const listeners = new Map();
  return {
    addEventListener(type, handler) {
      listeners.set(type, handler);
    },
    dispatch(type, payload) {
      listeners.get(type)?.(payload);
    },
    postMessage(payload) {
      this.lastMessage = payload;
    },
    removeEventListener(type) {
      listeners.delete(type);
    },
    terminate() {
      this.terminated = true;
    },
  };
}

test('PreviewRenderExecutor falls back to direct compilation when no worker is available', async () => {
  const executor = new PreviewRenderExecutor({
    compilePreviewDocumentLoader: async () => ({
      compilePreviewDocument({ fileList, markdownText }) {
        return {
          html: `<p>${markdownText}</p>`,
          stats: { fileCount: fileList.length },
        };
      },
    }),
    createWorkerFn: () => {
      throw new Error('worker unavailable');
    },
    getFileList: () => ['README.md'],
    getSourceFilePath: () => 'README.md',
  });

  const result = await executor.compile('Hello', 3);

  assert.deepEqual(result, {
    html: '<p>Hello</p>',
    stats: { fileCount: 1 },
  });
});

test('PreviewRenderExecutor compiles through the worker when available', async () => {
  const worker = createFakeWorker();
  const executor = new PreviewRenderExecutor({
    createWorkerFn: () => worker,
    getFileList: () => ['notes/today.md'],
  });

  const resultPromise = executor.compile('# Today', 7, {
    frontmatterCollapsed: true,
    frontmatterInteractive: true,
  });

  assert.deepEqual(worker.lastMessage, {
    attachmentApiPath: '/api/attachment',
    fileList: ['notes/today.md'],
    frontmatterCollapsed: true,
    frontmatterInteractive: true,
    markdownText: '# Today',
    renderVersion: 7,
    sourceFilePath: '',
    subpath: '',
    wikiLinkAutoCreate: true,
  });

  worker.dispatch('message', {
    data: {
      html: '<h1>Today</h1>',
      renderVersion: 7,
      stats: { headings: 1 },
    },
  });

  const result = await resultPromise;
  assert.deepEqual(result, {
    html: '<h1>Today</h1>',
    stats: { headings: 1 },
  });
});

test('PreviewRenderExecutor forwards section selection and disabled wiki-link auto-create to the worker', async () => {
  const worker = createFakeWorker();
  const executor = new PreviewRenderExecutor({
    createWorkerFn: () => worker,
    getFileList: () => ['notes/today.md'],
    getWikiLinkAutoCreate: () => false,
  });

  const resultPromise = executor.compile('# Today', 8, { subpath: '#today' });

  assert.equal(worker.lastMessage.wikiLinkAutoCreate, false);
  assert.equal(worker.lastMessage.subpath, '#today');

  worker.dispatch('message', {
    data: {
      html: '<h1>Today</h1>',
      renderVersion: 8,
      stats: { headings: 1 },
    },
  });

  await resultPromise;
});

test('PreviewRenderExecutor reuses the worker across superseded compiles', async () => {
  const worker = createFakeWorker();
  let workerCount = 0;
  const executor = new PreviewRenderExecutor({
    createWorkerFn: () => {
      workerCount += 1;
      return worker;
    },
    getFileList: () => [],
  });

  const firstPromise = executor.compile('# One', 1);
  const secondPromise = executor.compile('# Two', 2);

  assert.equal(workerCount, 1);
  assert.ok(!worker.terminated);
  assert.equal(worker.lastMessage.markdownText, '# Two');

  worker.dispatch('message', {
    data: { html: '<h1>One</h1>', renderVersion: 1, stats: {} },
  });
  worker.dispatch('message', {
    data: { html: '<h1>Two</h1>', renderVersion: 2, stats: {} },
  });

  await assert.rejects(firstPromise, /Superseded preview render/);
  assert.deepEqual(await secondPromise, { html: '<h1>Two</h1>', stats: {} });
});

test('PreviewRenderExecutor sends ordered path snapshots on changes and worker restarts', async () => {
  const files = ['docs/Guide.md', 'other/Guide.md'];
  const executor = new PreviewRenderExecutor({ createWorkerFn: createFakeWorker, getFileList: () => files });
  const compile = async (renderVersion, expected) => {
    const result = executor.compile('[[Guide]]', renderVersion);
    const worker = executor.worker;
    assert.deepEqual(worker.lastMessage.fileList, expected);
    worker.dispatch('message', { data: { renderVersion } });
    await result;
  };

  await compile(0, files);
  assert.equal(executor.worker.lastMessage.cacheFileList, undefined);
  await compile(1, files);
  assert.equal(executor.worker.lastMessage.cacheFileList, true);
  await compile(2, undefined);
  files.reverse();
  await compile(3, files);
  files[1] = 'Notes.md';
  await compile(4, files);
  await compile(5, undefined);
  executor.reset('Restart');
  await compile(6, files);
  files.length = 0;
  await compile(7, []);
});

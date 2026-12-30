import test from 'node:test';
import assert from 'node:assert/strict';

import { BrowserPreferencesPort } from '../../src/client/infrastructure/browser-preferences-port.js';

function createStorage() {
  const values = new Map();
  return {
    getItem(key) {
      return values.get(key) ?? null;
    },
    setItem(key, value) {
      values.set(key, String(value));
    },
  };
}

test('BrowserPreferencesPort defaults Vim mode to disabled and persists the opt-in', () => {
  const storage = createStorage();
  const preferences = new BrowserPreferencesPort({ storage });

  assert.equal(preferences.getVimModeEnabled(), false);

  preferences.setVimModeEnabled(true);

  assert.equal(preferences.getVimModeEnabled(), true);
  assert.equal(storage.getItem('collabmd-editor-vim-mode'), 'true');
});

test('preview width defaults safely and only persists known presets', () => {
  const storage = createStorage();
  const preferences = new BrowserPreferencesPort({ storage });
  assert.equal(preferences.getPreviewWidth(), 'default');
  preferences.setPreviewWidth('wide');
  preferences.setPreviewWidth('invalid');
  assert.equal(preferences.getPreviewWidth(), 'wide');
  storage.setItem('collabmd-preview-width', 'invalid');
  assert.equal(preferences.getPreviewWidth(), 'default');
});

test('preview panels store independent pins and widths and ignore malformed widths', () => {
  const storage = createStorage();
  const preferences = new BrowserPreferencesPort({ storage });
  preferences.setPreviewPanel('outline', { pinned: true, width: 352 });
  assert.deepEqual(preferences.getPreviewPanel('comments'), { pinned: false, width: null });
  assert.deepEqual(preferences.getPreviewPanel('outline'), { pinned: true, width: 352 });
  storage.setItem('collabmd-panel-outline-width', 'NaN');
  assert.deepEqual(preferences.getPreviewPanel('outline'), { pinned: true, width: null });
});

test('BrowserPreferencesPort stores editor view mode only for known values', () => {
  const storage = createStorage();
  const preferences = new BrowserPreferencesPort({ storage });

  assert.equal(preferences.getViewMode(), null);

  preferences.setViewMode('editor');
  assert.equal(preferences.getViewMode(), 'editor');

  preferences.setViewMode('tabs');
  assert.equal(preferences.getViewMode(), 'editor');
});

test('BrowserPreferencesPort keeps recent files newest-first and bounded', () => {
  const storage = createStorage();
  const preferences = new BrowserPreferencesPort({ storage });

  preferences.recordRecentFile('first.md');
  preferences.recordRecentFile('second.md');
  preferences.recordRecentFile('first.md');

  assert.deepEqual(preferences.getRecentFiles(), ['first.md', 'second.md']);

  for (let index = 0; index < 25; index += 1) {
    preferences.recordRecentFile(`file-${index}.md`);
  }

  assert.equal(preferences.getRecentFiles().length, 20);
  assert.equal(preferences.getRecentFiles()[0], 'file-24.md');
});

test('table widths keep the 100 most recently customized tables and discard resets', () => {
  const storage = createStorage();
  const preferences = new BrowserPreferencesPort({ storage });
  for (let i = 0; i < 100; i += 1) {
    preferences.setTableWidths(String(i), [100, null]);
  }
  assert.equal(preferences.getTableWidths().size, 100);
  preferences.setTableWidths('0', [200, null]);
  preferences.setTableWidths('100', [null, 140]);
  const saved = new BrowserPreferencesPort({ storage }).getTableWidths();
  assert.equal(saved.size, 100);
  assert.deepEqual(saved.get('0'), [200, null]);
  assert.equal(saved.has('1'), false);
  assert.deepEqual(saved.get('100'), [null, 140]);
  preferences.setTableWidths('0', [null, null]);
  assert.equal(preferences.getTableWidths().has('0'), false);
  storage.setItem('collabmd-table-widths', 'invalid');
  assert.equal(preferences.getTableWidths().size, 0);
});

test('table wrapping defaults to enabled and persists the opt-out', () => {
  const storage = createStorage();
  const preferences = new BrowserPreferencesPort({ storage });

  assert.equal(preferences.getTableWrapEnabled(), true);

  preferences.setTableWrapEnabled(false);
  assert.equal(preferences.getTableWrapEnabled(), false);
  assert.equal(storage.getItem('collabmd-table-wrap'), 'false');

  preferences.setTableWrapEnabled(true);
  assert.equal(preferences.getTableWrapEnabled(), true);
});

test('comment highlight mode defaults to subtle and only persists known modes', () => {
  const storage = createStorage();
  const preferences = new BrowserPreferencesPort({ storage });

  assert.equal(preferences.getCommentHighlightMode(), 'subtle');

  preferences.setCommentHighlightMode('author');
  assert.equal(preferences.getCommentHighlightMode(), 'author');
  assert.equal(storage.getItem('collabmd-comment-highlight'), 'author');

  preferences.setCommentHighlightMode('neon');
  assert.equal(preferences.getCommentHighlightMode(), 'author');

  storage.setItem('collabmd-comment-highlight', 'neon');
  assert.equal(preferences.getCommentHighlightMode(), 'subtle');
});

test('BrowserPreferencesPort defaults the rendered diff granularity to word and persists the choice', () => {
  const storage = createStorage();
  const preferences = new BrowserPreferencesPort({ storage });

  assert.equal(preferences.getDiffRenderGranularity(), 'word');

  preferences.setDiffRenderGranularity('line');
  assert.equal(preferences.getDiffRenderGranularity(), 'line');

  preferences.setDiffRenderGranularity('nonsense');
  assert.equal(preferences.getDiffRenderGranularity(), 'word');
});

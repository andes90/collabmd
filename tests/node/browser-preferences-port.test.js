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

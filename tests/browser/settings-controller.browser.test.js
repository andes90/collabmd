import { afterEach, describe, expect, it, vi } from 'vitest';

import { BrowserPreferencesPort } from '../../src/client/infrastructure/browser-preferences-port.js';
import { SettingsController } from '../../src/client/presentation/settings-controller.js';

function mountDialog() {
  document.body.innerHTML = `
    <button id="trigger">Settings</button>
    <dialog id="dialog">
      <button type="button" data-user-settings-close>Close</button>
      <input type="checkbox" id="table-wrap">
      <select id="comment-highlight">
        <option value="subtle">Subtle</option>
        <option value="author">Author</option>
      </select>
    </dialog>
  `;
  return {
    commentHighlightSelect: document.getElementById('comment-highlight'),
    dialog: document.getElementById('dialog'),
    tableWrapCheckbox: document.getElementById('table-wrap'),
    trigger: document.getElementById('trigger'),
  };
}

function createStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: vi.fn((key) => values.get(key) ?? null),
    setItem: vi.fn((key, value) => values.set(key, String(value))),
  };
}

describe('SettingsController', () => {
  let elements;

  afterEach(() => {
    elements?.dialog?.close();
    document.body.innerHTML = '';
    delete document.documentElement.dataset.tableWrap;
    delete document.documentElement.dataset.commentHighlight;
  });

  it('applies stored preferences to the document at construction', () => {
    elements = mountDialog();
    const preferences = new BrowserPreferencesPort({
      storage: createStorage({ 'collabmd-table-wrap': 'false', 'collabmd-comment-highlight': 'author' }),
    });

    new SettingsController({ preferences, ...elements });

    expect(document.documentElement.dataset.tableWrap).toBe('off');
    expect(document.documentElement.dataset.commentHighlight).toBe('author');
  });

  it('syncs controls from stored preferences when the dialog opens', () => {
    elements = mountDialog();
    const preferences = new BrowserPreferencesPort({
      storage: createStorage({ 'collabmd-table-wrap': 'false' }),
    });
    const controller = new SettingsController({ preferences, ...elements });

    elements.trigger.click();

    expect(elements.dialog.open).toBe(true);
    expect(controller.tableWrapCheckbox.checked).toBe(false);
    expect(controller.commentHighlightSelect.value).toBe('subtle');
  });

  it('persists and applies changes immediately', () => {
    elements = mountDialog();
    const storage = createStorage();
    const preferences = new BrowserPreferencesPort({ storage });
    const onChange = vi.fn();
    new SettingsController({ onChange, preferences, ...elements });
    elements.tableWrapCheckbox.checked = false;
    elements.tableWrapCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
    expect(storage.setItem).toHaveBeenCalledWith('collabmd-table-wrap', 'false');
    expect(document.documentElement.dataset.tableWrap).toBe('off');

    elements.commentHighlightSelect.value = 'author';
    elements.commentHighlightSelect.dispatchEvent(new Event('change', { bubbles: true }));
    expect(storage.setItem).toHaveBeenCalledWith('collabmd-comment-highlight', 'author');
    expect(document.documentElement.dataset.commentHighlight).toBe('author');
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('closes from the close button', () => {
    elements = mountDialog();
    const preferences = new BrowserPreferencesPort({ storage: createStorage() });
    new SettingsController({ preferences, ...elements });

    elements.trigger.click();
    expect(elements.dialog.open).toBe(true);
    document.querySelector('[data-user-settings-close]').click();
    expect(elements.dialog.open).toBe(false);
  });
});

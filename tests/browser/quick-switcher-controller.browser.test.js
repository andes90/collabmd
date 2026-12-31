import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { QuickSwitcherController } from '../../src/client/presentation/quick-switcher-controller.js';

describe('QuickSwitcherController file results', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <button id="launcher">Search</button>
      <dialog id="quickSwitcher">
        <button data-qs-mode="files">Files</button>
        <button data-qs-mode="text">Text</button>
        <input id="quickSwitcherInput" autofocus>
        <div id="quickSwitcherHint"></div>
        <div id="quickSwitcherScope"></div>
        <div id="quickSwitcherResults" aria-busy="false"></div>
      </dialog>
    `;
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('uses the native dialog while preserving mode-switch focus', () => {
    const controller = new QuickSwitcherController({
      getFileList: () => ['README.md'],
      onFileSelect: vi.fn(),
    });
    controller.open();

    document.querySelector('[data-qs-mode="text"]').click();
    expect(controller.input).toHaveFocus();

    document.querySelector('[data-qs-mode="text"]').focus();
    controller.close();
    expect(controller.overlay.open).toBe(false);
  });

  it('maintains accessible combobox, tab, and loading state', () => {
    const controller = new QuickSwitcherController({
      getFileList: () => ['README.md'],
      getSearchConfig: () => ({ available: true, minQueryLength: 2 }),
      onFileSelect: vi.fn(),
      searchText: () => new Promise(() => {}),
    });

    controller.open();
    expect(controller.input).toHaveAttribute('aria-expanded', 'true');
    expect(controller.modeTabs[0]).toHaveAttribute('tabindex', '0');
    expect(controller.modeTabs[1]).toHaveAttribute('tabindex', '-1');

    controller.input.value = 'needle';
    controller.modeTabs[1].click();
    expect(controller.resultsList).toHaveAttribute('aria-busy', 'true');

    controller.modeTabs[0].click();
    expect(controller.resultsList).toHaveAttribute('aria-busy', 'false');

    controller.modeTabs[0].focus();
    controller.modeTabs[0].dispatchEvent(new KeyboardEvent('keydown', {
      bubbles: true,
      key: 'ArrowRight',
    }));
    expect(controller.mode).toBe('text');
    expect(controller.modeTabs[1]).toHaveFocus();

    controller.close();
    expect(controller.input).toHaveAttribute('aria-expanded', 'false');
  });

  it('disables unavailable text search before mode switching', () => {
    const controller = new QuickSwitcherController({
      getFileList: () => ['README.md', 'docs/guide.md'],
      getSearchConfig: () => ({
        available: false,
        unavailableReason: 'ripgrep is not installed on the server',
      }),
      onFileSelect: vi.fn(),
    });
    const textTab = document.querySelector('[data-qs-mode="text"]');

    expect(textTab).toBeDisabled();
    expect(textTab).toHaveAttribute('title', 'ripgrep is not installed on the server');
    textTab.click();
    expect(controller.mode).toBe('files');

    controller.filterFiles();
    controller.input.dispatchEvent(new KeyboardEvent('keydown', {
      bubbles: true,
      key: 'Tab',
    }));
    expect(controller.selectedIndex).toBe(1);
  });

  it('shows file extensions in the file list', () => {
    const controller = new QuickSwitcherController({
      getFileList: () => ['docs/guide.pdf', 'assets/photo.png', 'diagrams/flow.mmd'],
      onFileSelect: vi.fn(),
    });

    controller.filterFiles();

    expect(document.querySelector('.qs-result-name')).toHaveTextContent('guide.pdf');
    expect(document.querySelector('.qs-result-path')).toHaveAttribute('title', 'docs');
    controller.input.value = 'pdf';
    controller.filterFiles();
    expect(document.querySelector('.qs-result-name')).toHaveTextContent('guide.pdf');
    expect(document.querySelector('.qs-result-name mark')).toHaveTextContent('pdf');
  });

  it('confirms the current query when Enter precedes the filename filter', () => {
    const onFileSelect = vi.fn();
    const controller = new QuickSwitcherController({
      getFileList: () => ['old.md', 'docs/guide.md'],
      onFileSelect,
    });
    controller.open();
    expect(controller.filteredFiles[0]).toBe('old.md');

    controller.input.value = 'absent';
    controller.input.dispatchEvent(new Event('input'));
    controller.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(onFileSelect).not.toHaveBeenCalled();
    expect(controller.overlay.open).toBe(true);

    controller.input.value = 'guide';
    controller.input.dispatchEvent(new Event('input'));
    controller.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(onFileSelect).toHaveBeenCalledWith('docs/guide.md');
    expect(controller.overlay.open).toBe(false);
  });

  it('deduplicates suggestions and keeps the selected file when content arrives', async () => {
    document.querySelector('[data-qs-mode="files"]').insertAdjacentHTML('beforebegin', '<button data-qs-mode="all">All</button>');
    const onFileSelect = vi.fn();
    const pending = Promise.withResolvers();
    const controller = new QuickSwitcherController({
      getFileList: () => ['alpha.md', 'alphabet.md', 'linked.md'],
      getRecentFiles: () => ['alpha.md'],
      getRelatedFiles: () => ['alpha.md', 'linked.md', 'deleted.md'],
      getSearchConfig: () => ({ available: true }),
      onFileSelect,
      searchDebounceMs: 0,
      searchText: () => pending.promise,
    });
    controller.open();
    expect(controller.rows.map(({ file }) => file)).toEqual(['alpha.md', 'linked.md', 'alphabet.md']);
    expect(controller.rows[1].section).toBe('Related to this document');
    controller.input.value = 'alpha';
    controller.input.dispatchEvent(new Event('input'));
    controller.moveSelection(1);
    const selected = controller.input.getAttribute('aria-activedescendant');
    pending.resolve({ headings: [{ file: 'linked.md', text: 'Alpha', line: 5 }] });
    await vi.waitFor(() => expect(controller.rows).toHaveLength(3));
    expect(controller.input).toHaveAttribute('aria-activedescendant', selected);
    controller.confirmSelection();
    expect(onFileSelect).toHaveBeenCalledWith('alphabet.md');
  });

  it('highlights a heading result even when its file ranks below the filename cutoff', async () => {
    const file = 'long-guide-name.md';
    const controller = new QuickSwitcherController({
      getFileList: () => [...Array.from({ length: 40 }, (_, i) => `guide-${i}.md`), file],
      searchDebounceMs: 0,
      searchText: async () => ({ headings: [{ file, line: 2, text: 'Guide' }] }),
    });
    controller.open();
    controller.setMode('all');
    controller.input.value = 'guide';
    controller.handleInput();
    expect(controller.filteredFiles).not.toContain(file);
    await vi.waitFor(() => expect(document.querySelector('.qs-with-excerpt .qs-result-name mark')).toHaveTextContent('guide'));
    controller.close();
  });

  it('keeps a ninth heading as a content result and highlights the original Unicode text', async () => {
    const headings = Array.from({ length: 9 }, (_, i) => ({ file: `file-${i}.md`, line: 1, text: 'İ API Guide' }));
    const controller = new QuickSwitcherController({
      getFileList: () => [],
      searchDebounceMs: 0,
      searchText: async () => ({
        headings,
        files: headings.map(({ file, line, text }) => ({
          file, snippets: [{ line, text, matchStart: 2, matchEnd: 5 }],
        })),
      }),
    });
    controller.open();
    controller.setMode('all');
    controller.input.value = 'api guide';
    controller.handleInput();
    await vi.waitFor(() => expect(controller.rows).toHaveLength(9));
    expect(controller.rows[8]).toMatchObject({ file: 'file-8.md', section: 'Content' });
    expect(document.querySelectorAll('.qs-text-snippet mark')).toHaveLength(18);
    expect(document.querySelector('.qs-text-snippet mark')).toHaveTextContent('API');
    controller.close();
  });

  it('explains the switch to phrase search only above eight distinct keywords', () => {
    const controller = new QuickSwitcherController({ getFileList: () => [] });
    controller.open();
    controller.input.value = 'one two three four five six seven eight eight';
    controller.handleInput();
    expect(controller.scope).toHaveAttribute('aria-hidden', 'true');
    controller.input.value += ' nine';
    controller.handleInput();
    expect(controller.scope).toHaveAttribute('aria-hidden', 'false');
    expect(controller.scope.textContent).toBe('Searching as a phrase. Use up to 8 distinct words to match in any order.');
    controller.input.value = 'one two';
    controller.handleInput();
    expect(controller.scope).toHaveAttribute('aria-hidden', 'true');
    controller.close();
  });

  it('replays the mode and case setting of a recent exact search', async () => {
    document.querySelector('#quickSwitcherInput').insertAdjacentHTML('afterend', '<button id="quickSwitcherMatchCase">Aa</button>');
    const searchText = vi.fn(async () => ({
      files: [{ file: 'notes.md', snippets: [{ text: 'Payment Timeout', line: 1, matchStart: 0, matchEnd: 15 }] }],
    }));
    const controller = new QuickSwitcherController({
      getFileList: () => ['notes.md'], getSearchConfig: () => ({ available: true }),
      searchDebounceMs: 0, searchText,
    });
    controller.open();
    controller.setMode('text');
    controller.input.value = 'Payment Timeout';
    controller.caseButton.click();
    await vi.waitFor(() => expect(controller.textResultItems).toHaveLength(1));
    controller.confirmSelection();
    expect(controller.overlay.open).toBe(false);
    controller.open();
    controller.setMode('all');
    controller.caseButton.click();
    controller.resultsList.querySelector('.qs-result-item').click();
    expect(controller.mode).toBe('text');
    expect(controller.caseButton).toHaveAttribute('aria-pressed', 'true');
    await vi.waitFor(() => expect(searchText).toHaveBeenCalledTimes(2));
    expect(searchText).toHaveBeenLastCalledWith(expect.objectContaining({ caseSensitive: true, query: 'Payment Timeout' }));
    controller.close();
  });
});

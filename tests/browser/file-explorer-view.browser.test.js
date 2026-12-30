import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { uiFeatureTabActivityMethods } from '../../src/client/application/app-shell/ui-feature-tab-activity.js';
import { FileExplorerController } from '../../src/client/presentation/file-explorer-controller.js';
import { FileExplorerView } from '../../src/client/presentation/file-explorer-view.js';

function createView(overrides = {}) {
  document.body.innerHTML = `
    <input id="fileSearchInput">
    <div class="hidden" id="fileSearchStatus"></div>
    <button id="fileExplorerOptionsBtn" type="button"></button>
    <nav id="fileTree"></nav>
  `;

  const view = new FileExplorerView({
    mobileBreakpointQuery: { matches: true },
    onEntryDrop: vi.fn(),
    onDirectoryToggle: vi.fn(),
    onFileContextMenu: vi.fn(),
    onFileSelect: vi.fn(),
    onSearchChange: vi.fn(),
    onTreeContextMenu: vi.fn(),
    onValidateDrop: vi.fn(() => true),
    ...overrides,
  });
  view.initialize();
  return view;

}

describe('FileExplorerView mobile interactions', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('supports keyboard navigation and focus restoration in desktop file menus', () => {
    const view = createView({ mobileBreakpointQuery: { matches: false } });
    const trigger = document.getElementById('fileExplorerOptionsBtn');
    trigger.focus();

    view.showContextMenu({ clientX: 10, clientY: 10, currentTarget: trigger, target: trigger }, [
      { label: 'Rename', onSelect: vi.fn() },
      { label: 'Delete', onSelect: vi.fn() },
    ]);

    const menu = document.querySelector('[role="menu"]');
    expect(document.activeElement).toHaveTextContent('Rename');
    menu.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' }));
    expect(document.activeElement).toHaveTextContent('Delete');
    menu.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('closes desktop file menus on Tab without restoring trigger focus', () => {
    const view = createView({ mobileBreakpointQuery: { matches: false } });
    const trigger = document.getElementById('fileExplorerOptionsBtn');
    trigger.focus();
    view.showContextMenu({ clientX: 10, clientY: 10, currentTarget: trigger, target: trigger }, [
      { label: 'Rename', onSelect: vi.fn() },
    ]);

    const menu = document.querySelector('[role="menu"]');
    menu.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Tab' }));

    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).not.toBe(trigger);
  });

  it('does not install a stale outside-click listener after immediate Tab dismissal', () => {
    vi.useFakeTimers();
    const addEventListener = vi.spyOn(document, 'addEventListener');
    const view = createView({ mobileBreakpointQuery: { matches: false } });
    const trigger = document.getElementById('fileExplorerOptionsBtn');

    view.showContextMenu({ clientX: 10, clientY: 10, currentTarget: trigger, target: trigger }, [
      { label: 'Rename', onSelect: vi.fn() },
    ]);
    document.querySelector('[role="menu"]').dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, key: 'Tab' }),
    );
    vi.runAllTimers();

    expect(addEventListener).not.toHaveBeenCalledWith('click', expect.any(Function));
  });

  it('restores the file-action trigger after a blocking tab lock closes', () => {
    const view = createView();
    const trigger = document.getElementById('fileExplorerOptionsBtn');
    const workspace = document.createElement('main');
    const overlay = document.createElement('dialog');
    const takeover = document.createElement('button');
    workspace.append(trigger);
    overlay.append(takeover);
    document.body.append(workspace, overlay);
    trigger.focus();

    view.showContextMenu({ currentTarget: trigger, target: trigger }, [
      { label: 'Rename', onSelect: vi.fn() },
    ]);

    const context = {
      elements: {
        tabLockCopy: document.createElement('p'),
        tabLockOverlay: overlay,
        tabLockTakeoverButton: takeover,
        tabLockTitle: document.createElement('h2'),
      },
    };
    Object.assign(context, uiFeatureTabActivityMethods);
    context.showTabLockOverlay({ reason: 'taken-over' });

    expect(document.querySelector('.file-action-sheet')).toBeNull();
    expect(document.activeElement).toBe(takeover);
    context.hideTabLockOverlay();
    expect(document.activeElement).toBe(trigger);
  });

  it('opens mobile file actions as a focused modal sheet and restores focus', () => {
    const view = createView();
    const trigger = document.getElementById('fileExplorerOptionsBtn');
    trigger.focus();

    view.showContextMenu({ currentTarget: trigger, target: trigger }, [
      { label: 'Rename', onSelect: vi.fn() },
    ]);

    const sheet = document.querySelector('.file-action-sheet');
    expect(sheet).toBeInstanceOf(HTMLDialogElement);
    expect(sheet.open).toBe(true);
    expect(document.activeElement).toHaveTextContent('Rename');
    sheet.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(document.querySelector('.file-action-sheet')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('opens file actions after a mobile long press', () => {
    vi.useFakeTimers();
    const onFileContextMenu = vi.fn();
    const view = createView({ onFileContextMenu });

    view.render({
      activeFilePath: null,
      expandedDirs: new Set(),
      reset: true,
      searchMatches: [],
      searchQuery: '',
      tree: [{ name: 'README.md', path: 'README.md', type: 'file' }],
    });

    const item = document.querySelector('.file-tree-file');
    item.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true,
      button: 0,
      clientX: 24,
      clientY: 18,
      pointerId: 1,
      pointerType: 'touch',
    }));

    vi.advanceTimersByTime(421);

    expect(onFileContextMenu).toHaveBeenCalledTimes(1);
    expect(onFileContextMenu.mock.calls[0][1]).toEqual({ filePath: 'README.md', type: 'file' });
  });

  it('renders file-level open comment counts', () => {
    const view = createView();

    view.render({
      activeFilePath: null,
      threadCounts: new Map([['README.md', 2]]),
      expandedDirs: new Set(),
      reset: true,
      searchMatches: [],
      searchQuery: '',
      tree: [{ name: 'README.md', path: 'README.md', type: 'file' }],
    });

    const item = document.querySelector('.file-tree-file');
    expect(item.classList.contains('has-comments')).toBe(true);
    expect(item.dataset.threadCount).toBe('2');
    expect(item.querySelector('.file-tree-comment-count').textContent).toBe('2');
  });

  it('shows file extensions when the explorer preference is enabled', () => {
    const view = createView();
    const render = (showFileExtensions) => view.render({
      activeFilePath: null,
      expandedDirs: new Set(),
      reset: true,
      searchMatches: [],
      searchQuery: '',
      showFileExtensions,
      tree: [{ name: '3-drawio.drawio', path: '3-drawio.drawio', type: 'drawio' }],
    });

    render(false);
    expect(document.querySelector('.file-tree-name')?.textContent).toBe('3-drawio');

    render(true);
    expect(document.querySelector('.file-tree-name')?.textContent).toBe('3-drawio.drawio');
  });

  it('shows search context and match count', () => {
    const view = createView();
    view.render({
      activeFilePath: null,
      expandedDirs: new Set(),
      reset: true,
      searchMatches: [{ name: 'guide.md', path: 'docs/guides/guide.md', type: 'file' }],
      searchQuery: 'Guide',
      tree: [],
    });

    expect(document.querySelector('.file-tree-search-copy > .file-tree-name')).toHaveTextContent('guide.md');
    expect(document.querySelector('.file-tree-search-copy > .file-tree-search-path')).toHaveTextContent('docs/guides');
    expect(document.querySelector('.file-tree-search-result')).toHaveAttribute('title', 'docs/guides/guide.md');
    expect(document.querySelector('.file-tree-search-result')).toHaveAttribute('aria-label', 'docs/guides/guide.md');
    expect(document.getElementById('fileSearchStatus')).toHaveTextContent('1 match');
  });

  it('toggles file extensions from the sidebar options menu', () => {
    createView();
    const onShowFileExtensionsChange = vi.fn();
    const controller = new FileExplorerController({
      mobileBreakpointQuery: { matches: false },
      onFileDelete: vi.fn(),
      onFileSelect: vi.fn(),
      onShowFileExtensionsChange,
      toastController: { show: vi.fn() },
      vaultClient: { readTree: vi.fn() },
    });
    controller.initialize();
    controller.setTree([{ name: '3-drawio.drawio', path: '3-drawio.drawio', type: 'drawio' }], { reset: true });

    document.getElementById('fileExplorerOptionsBtn').click();

    const option = document.querySelector('.create-menu-item');
    expect(option?.textContent).toContain('Show file extensions');
    expect(option?.textContent).toContain('Off');
    option.click();

    expect(onShowFileExtensionsChange).toHaveBeenCalledWith(true);
    expect(document.querySelector('.file-tree-name')?.textContent).toBe('3-drawio.drawio');
  });

  it('cancels a long press when the pointer moves like a scroll gesture', () => {
    vi.useFakeTimers();
    const onFileContextMenu = vi.fn();
    const view = createView({ onFileContextMenu });

    view.render({
      activeFilePath: null,
      expandedDirs: new Set(),
      reset: true,
      searchMatches: [],
      searchQuery: '',
      tree: [{ name: 'README.md', path: 'README.md', type: 'file' }],
    });

    const item = document.querySelector('.file-tree-file');
    item.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true,
      button: 0,
      clientX: 24,
      clientY: 18,
      pointerId: 2,
      pointerType: 'touch',
    }));
    item.dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true,
      clientX: 24,
      clientY: 36,
      pointerId: 2,
      pointerType: 'touch',
    }));

    vi.advanceTimersByTime(421);

    expect(onFileContextMenu).not.toHaveBeenCalled();
  });
});

describe('FileExplorerView drag and drop', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('emits a drop payload for directory targets on desktop', () => {
    const onEntryDrop = vi.fn();
    const onValidateDrop = vi.fn(() => true);
    const view = createView({
      mobileBreakpointQuery: { matches: false },
      onEntryDrop,
      onValidateDrop,
    });

    view.render({
      activeFilePath: null,
      expandedDirs: new Set(['docs']),
      reset: true,
      searchMatches: [],
      searchQuery: '',
      tree: [
        { name: 'README.md', path: 'README.md', type: 'file' },
        {
          children: [],
          name: 'docs',
          path: 'docs',
          type: 'directory',
        },
      ],
    });

    const transfer = new DataTransfer();
    const fileItem = document.querySelector('.file-tree-file');
    const directoryItem = document.querySelector('.file-tree-dir');

    fileItem.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: transfer }));
    directoryItem.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    directoryItem.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));

    expect(onValidateDrop).toHaveBeenCalledWith({
      destinationDirectory: 'docs',
      sourcePath: 'README.md',
      sourceType: 'file',
    });
    expect(onEntryDrop).toHaveBeenCalledWith({
      destinationDirectory: 'docs',
      sourcePath: 'README.md',
      sourceType: 'file',
    });
  });

  it('disables drag interactions while search results are shown', () => {
    const onEntryDrop = vi.fn();
    const onValidateDrop = vi.fn(() => true);
    const view = createView({
      mobileBreakpointQuery: { matches: false },
      onEntryDrop,
      onValidateDrop,
    });

    view.render({
      activeFilePath: null,
      expandedDirs: new Set(),
      reset: true,
      searchMatches: [{ name: 'README.md', path: 'README.md', type: 'file' }],
      searchQuery: 'read',
      tree: [{ name: 'README.md', path: 'README.md', type: 'file' }],
    });

    const fileItem = document.querySelector('.file-tree-file');
    expect(fileItem.draggable).toBe(false);
    fileItem.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: new DataTransfer() }));

    expect(onValidateDrop).not.toHaveBeenCalled();
    expect(onEntryDrop).not.toHaveBeenCalled();
  });

  it('marks invalid directory drop targets with a rejected state', () => {
    const view = createView({
      mobileBreakpointQuery: { matches: false },
      onValidateDrop: vi.fn(() => false),
    });

    view.render({
      activeFilePath: null,
      expandedDirs: new Set(['docs']),
      reset: true,
      searchMatches: [],
      searchQuery: '',
      tree: [
        { name: 'README.md', path: 'README.md', type: 'file' },
        {
          children: [],
          name: 'docs',
          path: 'docs',
          type: 'directory',
        },
      ],
    });

    const transfer = new DataTransfer();
    const fileItem = document.querySelector('.file-tree-file');
    const directoryItem = document.querySelector('.file-tree-dir');

    fileItem.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: transfer }));
    directoryItem.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }));

    expect(directoryItem.classList.contains('is-drop-invalid')).toBe(true);
    expect(directoryItem.classList.contains('is-drop-target')).toBe(false);
  });

  it('treats the empty tree surface as a root drop target', () => {
    const onEntryDrop = vi.fn();
    const view = createView({
      mobileBreakpointQuery: { matches: false },
      onEntryDrop,
      onValidateDrop: vi.fn(() => true),
    });

    view.render({
      activeFilePath: null,
      expandedDirs: new Set(),
      reset: true,
      searchMatches: [],
      searchQuery: '',
      tree: [{ name: 'notes.md', path: 'notes.md', type: 'file' }],
    });

    const transfer = new DataTransfer();
    const fileItem = document.querySelector('.file-tree-file');
    const tree = document.getElementById('fileTree');
    const rootZone = document.querySelector('.file-tree-root-drop-zone');

    fileItem.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: transfer }));
    expect(tree.dataset.dragActive).toBe('true');
    view.handleRootZoneDragOver({
      dataTransfer: transfer,
      preventDefault() {},
      stopPropagation() {},
      target: rootZone,
    });
    view.handleRootZoneDrop({
      dataTransfer: transfer,
      preventDefault() {},
      stopPropagation() {},
      target: rootZone,
    });

    expect(tree.classList.contains('is-drop-target-root')).toBe(false);
    expect(rootZone.classList.contains('is-drop-target')).toBe(false);
    expect(onEntryDrop).toHaveBeenCalledWith({
      destinationDirectory: '',
      sourcePath: 'notes.md',
      sourceType: 'file',
    });
  });
});

describe('File explorer reveal behavior', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('scrolls the matching file into view when revealed', () => {
    const view = createView();

    view.render({
      activeFilePath: null,
      expandedDirs: new Set(['docs']),
      reset: true,
      searchMatches: [],
      searchQuery: '',
      tree: [{
        children: [
          { name: 'guide.md', path: 'docs/guide.md', type: 'file' },
        ],
        name: 'docs',
        path: 'docs',
        type: 'directory',
      }],
    });

    const item = document.querySelector('[data-path="docs/guide.md"]');
    item.scrollIntoView = vi.fn();

    view.revealFile('docs/guide.md');

    expect(item.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('includes PDFs in file lists used by wiki links and file search', () => {
    document.body.innerHTML = `
      <input id="fileSearchInput">
      <nav id="fileTree"></nav>
    `;

    const controller = new FileExplorerController({
      mobileBreakpointQuery: { matches: true },
      onFileDelete: vi.fn(),
      onFileSelect: vi.fn(),
      toastController: { show: vi.fn() },
      vaultClient: { readTree: vi.fn() },
    });

    controller.setTree([{ name: 'guide.pdf', path: 'docs/guide.pdf', type: 'pdf' }], { reset: true });

    expect(controller.flatFiles).toEqual(['docs/guide.pdf']);
    expect(controller.flatDocumentFiles).toEqual(['docs/guide.pdf']);
    expect(controller.flatDocumentFiles).toBe(controller.flatDocumentFiles);
    controller.state.setSearchQuery('guide');
    expect(controller.state.getSearchMatches()).toEqual([
      { name: 'guide.pdf', path: 'docs/guide.pdf', type: 'pdf' },
    ]);
  });

  it('adopts matching live snapshots without rebuilding and accepts later live changes', () => {
    document.body.innerHTML = '<nav id="fileTree"></nav>';
    const controller = new FileExplorerController({});
    const initial = [{ name: 'guide.md', path: 'guide.md', type: 'file', mtimeMs: 1 }];
    controller.setTree(initial);
    const row = document.querySelector('.file-tree-file');
    row.focus();
    const files = controller.flatDocumentFiles;
    const live = structuredClone(initial);
    controller.setTree(live, { reset: true });
    expect(document.activeElement).toBe(row);
    expect(controller.flatDocumentFiles).toBe(files);
    expect(controller.state.tree).toBe(live);
    live[0].mtimeMs++;
    controller.setTree(live, { metadataOnly: true, changedPaths: ['guide.md'] });
    expect(controller.fileEntries[0].mtimeMs).toBe(2);
    expect(document.activeElement).toBe(row);
    controller.setTree([{ name: 'other.md', path: 'other.md', type: 'file' }], { reset: true });
    expect(controller.flatFiles).toEqual(['other.md']);
    expect(row.isConnected).toBe(false);
  });

  it('keeps a newer live tree when the initial HTTP request finishes late', async () => {
    document.body.innerHTML = '<nav id="fileTree"></nav>';
    const controller = new FileExplorerController({ vaultClient: { readTree: async () => ({ tree: [] }) } });
    const pending = controller.refresh();
    controller.setTree([{ name: 'live.md', path: 'live.md', type: 'file' }], { reset: true });
    await pending;
    expect(controller.flatFiles).toEqual(['live.md']);
  });

  it('mounts large file lists on demand for focus, reveal and search', () => {
    document.body.innerHTML = '<input id="fileSearchInput"><nav id="fileTree"></nav>';
    const controller = new FileExplorerController({});
    controller.view.initialize();
    const files = Array.from({ length: 2000 }, (_, i) => ({
      name: `note-${i}.md`, path: `note-${i}.md`, type: 'file',
    }));
    controller.setTree(files);
    const item = (i) => document.querySelector(`[data-path="note-${i}.md"]`);
    expect(controller.flatFiles).toHaveLength(files.length);
    expect(document.querySelectorAll('.file-tree-item').length).toBeLessThan(150);
    expect(item(40)).toBeNull();
    item(39).focus();
    expect(item(40)).not.toBeNull();
    expect(item(1000)).toBeNull();
    controller.setThreadCounts(new Map([['note-1000.md', 2]]));
    controller.revealFile('note-1000.md');
    expect(item(1000).classList.contains('active')).toBe(true);
    expect(item(1000).dataset.threadCount).toBe('2');
    const batch = item(1000).parentElement;
    controller.view.unmountBatch(batch);
    expect(item(1000)).not.toBeNull();
    controller.setActiveFile('note-1.md');
    controller.view.unmountBatch(batch);
    expect(item(1000)).toBeNull();
    controller.state.setSearchQuery('note-1000.md');
    controller.renderTree();
    expect(item(1000)).not.toBeNull();
    expect(controller.view.fileBatches.size).toBe(0);
  });

  it('keeps focused rows and search results on timestamp updates while refreshing quick-switcher metadata', () => {
    document.body.innerHTML = '<input id="fileSearchInput"><nav id="fileTree"></nav>';
    const controller = new FileExplorerController({});
    const tree = [{ name: 'guide.md', path: 'guide.md', type: 'file', mtimeMs: 1 }];
    const update = { changedPaths: ['guide.md'], metadataOnly: true };
    controller.setTree(tree);
    controller.setActiveFile('guide.md');
    for (const query of ['', 'guide']) {
      controller.state.setSearchQuery(query);
      controller.renderTree();
      const row = document.querySelector('.file-tree-file.active');
      row.focus();
      const previous = controller.fileEntries;
      tree[0].mtimeMs++;
      controller.setTree(tree, update);
      expect(document.activeElement).toBe(row);
      expect(document.querySelector('.file-tree-file.active')).toBe(row);
      expect(controller.fileEntries).not.toBe(previous);
      expect(controller.fileEntries[0].mtimeMs).toBe(tree[0].mtimeMs);
    }

    const replacement = [{ name: 'other.md', path: 'other.md', type: 'file' }];
    controller.setTree(replacement, update);
    expect(document.querySelector('.file-tree-file')).toBeNull();
    replacement.push(tree[0]);
    controller.setTree(replacement, { ...update, reset: true });
    expect(document.querySelector('.file-tree-file.active')?.dataset.path).toBe('guide.md');
  });

  it('reveals an unfiltered quick-switcher file without rebuilding the tree', () => {
    document.body.innerHTML = '<input id="fileSearchInput"><nav id="fileTree"></nav>';
    const controller = new FileExplorerController({});
    controller.setTree([
      { name: 'guide.md', path: 'guide.md', type: 'file' },
      { name: 'notes.md', path: 'notes.md', type: 'file' },
    ]);
    controller.setActiveFile('guide.md');
    const guide = document.querySelector('[data-path="guide.md"]');
    const notes = document.querySelector('[data-path="notes.md"]');
    const scroll = vi.spyOn(notes, 'scrollIntoView');

    controller.revealFile('notes.md', { clearSearch: true });

    expect(guide.isConnected).toBe(true);
    expect(guide.classList.contains('active')).toBe(false);
    expect(document.querySelector('.file-tree-file.active')).toBe(notes);
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('cancels a pending tree search when revealing a quick-switcher file', () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<input id="fileSearchInput"><nav id="fileTree"></nav>';
    const controller = new FileExplorerController({});
    controller.view.initialize();
    controller.setTree([{ name: 'guide.md', path: 'guide.md', type: 'file' }]);
    const input = document.getElementById('fileSearchInput');
    input.value = 'missing';
    input.dispatchEvent(new Event('input'));

    controller.revealFile('guide.md', { clearSearch: true });
    vi.runAllTimers();

    expect(input.value).toBe('');
    expect(document.querySelector('.file-tree-file.active')?.dataset.path).toBe('guide.md');
  });

  it('clears tree search before revealing a quick-switcher file', () => {
    document.body.innerHTML = `
      <input id="fileSearchInput">
      <nav id="fileTree"></nav>
    `;

    const scrollIntoView = vi.fn();
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;

    try {
      const controller = new FileExplorerController({
        mobileBreakpointQuery: { matches: true },
        onFileDelete: vi.fn(),
        onFileSelect: vi.fn(),
        toastController: { show: vi.fn() },
        vaultClient: { readTree: vi.fn() },
      });

      controller.setTree([{
        children: [{
          children: [
            { name: 'guide.md', path: 'docs/guides/guide.md', type: 'file' },
          ],
          name: 'guides',
          path: 'docs/guides',
          type: 'directory',
        }],
        name: 'docs',
        path: 'docs',
        type: 'directory',
      }], { reset: true });

      controller.state.setSearchQuery('guide');
      controller.renderTree();
      expect(document.querySelectorAll('.file-tree-children')).toHaveLength(0);

      controller.revealFile('docs/guides/guide.md', { clearSearch: true });

      expect(document.getElementById('fileSearchInput').value).toBe('');
      expect(document.querySelectorAll('.file-tree-dir')).toHaveLength(2);
      expect(document.querySelector('.file-tree-file.active')?.dataset.path).toBe('docs/guides/guide.md');
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    } finally {
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it('does not auto-scroll for normal active-file updates', () => {
    document.body.innerHTML = `
      <input id="fileSearchInput">
      <nav id="fileTree"></nav>
    `;

    const scrollIntoView = vi.fn();
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;

    try {
      const controller = new FileExplorerController({
        mobileBreakpointQuery: { matches: true },
        onFileDelete: vi.fn(),
        onFileSelect: vi.fn(),
        toastController: { show: vi.fn() },
        vaultClient: { readTree: vi.fn() },
      });

      controller.setTree([{
        children: [
          { name: 'guide.md', path: 'docs/guide.md', type: 'file' },
          { name: 'notes.md', path: 'docs/notes.md', type: 'file' },
        ],
        name: 'docs',
        path: 'docs',
        type: 'directory',
      }], { reset: true });

      controller.setActiveFile('docs/guide.md');
      const guideItem = document.querySelector('[data-path="docs/guide.md"]');
      const directoryItem = document.querySelector('[data-path="docs"]');

      controller.setActiveFile('docs/notes.md');
      controller.setThreadCounts(new Map([['docs/notes.md', 2]]));

      expect(document.querySelector('[data-path="docs/guide.md"]')).toBe(guideItem);
      expect(document.querySelector('[data-path="docs"]')).toBe(directoryItem);
      expect(document.querySelector('.file-tree-file.active')?.dataset.path).toBe('docs/notes.md');
      expect(document.querySelector('[data-path="docs/notes.md"] .file-tree-comment-count')?.textContent).toBe('2');
      directoryItem.click();
      expect(document.querySelector('[data-path="docs"]')).toBe(directoryItem);
      expect(scrollIntoView).not.toHaveBeenCalled();
    } finally {
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }
  });
});

describe('FileExplorerView vault switcher', () => {
  it('renders nothing for a single vault', () => {
    const view = createView();
    view.renderVaultSwitcher({ activeVaultId: 'solo', onVaultSelect: vi.fn(), vaults: [{ id: 'solo' }] });
    expect(document.getElementById('vaultSwitcher')).toBeNull();
  });

  it('opens a vault menu and notifies on pick', () => {
    const view = createView({ mobileBreakpointQuery: { matches: false } });
    const notify = vi.fn();
    view.renderVaultSwitcher({ activeVaultId: 'alpha', onVaultSelect: notify, vaults: [{ id: 'alpha' }, { id: 'beta' }] });

    const button = document.getElementById('vaultSwitcher');
    expect(button).not.toBeNull();
    expect(button.textContent).toContain('alpha');
    expect(button.getAttribute('aria-haspopup')).toBe('menu');

    button.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 10, clientY: 10 }));
    const items = Array.from(document.querySelectorAll('[role="menuitem"]'));
    expect(items.map((item) => item.textContent)).toEqual(['alpha', 'beta']);

    items[1].click();
    expect(notify).toHaveBeenCalledWith('beta');
    view.removeContextMenu();
  });
});

describe('FileExplorerView vault menu placement and filter', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('aligns the vault menu below the trigger button', () => {
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    const view = createView({ mobileBreakpointQuery: { matches: false } });
    view.renderVaultSwitcher({ activeVaultId: 'alpha', onVaultSelect: vi.fn(), vaults: [{ id: 'alpha' }, { id: 'beta' }] });

    const button = document.getElementById('vaultSwitcher');
    button.getBoundingClientRect = () => ({ bottom: 130, height: 30, left: 40, right: 240, top: 100, width: 200 });
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 300, clientY: 400 }));

    const menu = document.querySelector('.file-context-menu');
    expect(menu.style.left).toBe('40px');
    expect(menu.style.top).toBe('134px');
    expect(menu.style.minWidth).toBe('200px');
    view.removeContextMenu();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
  });

  it('filters long vault lists by typing', () => {
    const view = createView({ mobileBreakpointQuery: { matches: false } });
    const vaults = Array.from({ length: 10 }, (_, index) => ({ id: `vault-${index}` }));
    view.renderVaultSwitcher({ activeVaultId: 'vault-0', onVaultSelect: vi.fn(), vaults });

    document.getElementById('vaultSwitcher').dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 10, clientY: 10 }));
    const input = document.querySelector('.file-context-search');
    expect(input).not.toBeNull();

    input.value = 'vault-1';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const visible = Array.from(document.querySelectorAll('[role="menuitem"]')).filter((item) => !item.hidden);
    expect(visible.map((item) => item.textContent)).toEqual(['vault-1']);
    view.removeContextMenu();
  });

  it('includes the filter for short vault lists', () => {
    const view = createView({ mobileBreakpointQuery: { matches: false } });
    view.renderVaultSwitcher({ activeVaultId: 'alpha', onVaultSelect: vi.fn(), vaults: [{ id: 'alpha' }, { id: 'beta' }] });

    document.getElementById('vaultSwitcher').dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 10, clientY: 10 }));
    expect(document.querySelector('.file-context-search')).not.toBeNull();
    view.removeContextMenu();
  });
});

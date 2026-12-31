import { getVaultFileKind } from '../../domain/file-kind.js';
import { literalPattern, MAX_SEARCH_KEYWORDS, searchKeywords, searchTextCase } from '../../domain/search-keywords.js';
import { createFileSearchEntry, insertRankedMatch, matchSwitcherFile } from '../domain/file-search.js';
import {
  DEFAULT_SEARCH_DEBOUNCE_MS,
  QuickSwitcherTextSearchRunner,
  flattenTextResults,
  formatMatchCount,
} from './quick-switcher-text-search.js';

const FILE_ICON_PATHS = {
  base: '<path d="M7 4h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/><path d="M14 4v5h5"/><path d="M8 13h8"/><path d="M8 17h6"/><path d="M8 9h3"/>',
  diagram: '<rect x="3" y="4" width="7" height="6" rx="1"/><rect x="14" y="4" width="7" height="6" rx="1"/><rect x="8.5" y="14" width="7" height="6" rx="1"/><path d="M10 7h4"/><path d="M17.5 10v2.5"/><path d="M6.5 10v2.5"/><path d="M6.5 12.5h11"/>',
  excalidraw: '<path d="M12 19l7-7 3 3-7 7-3-3z"/><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/><path d="M2 2l7.586 7.586"/><circle cx="11" cy="11" r="2"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="m21 16-5-5L7 20"/><path d="m14 14 2 2"/>',
  mermaid: '<path d="M5 7.5c0-1.38 1.12-2.5 2.5-2.5 1.04 0 1.93.64 2.3 1.56A2.5 2.5 0 0 1 14 8.5v1"/><path d="M19 16.5c0 1.38-1.12 2.5-2.5 2.5-1.04 0-1.93-.64-2.3-1.56A2.5 2.5 0 0 1 10 15.5v-1"/><path d="M8 10.5h8"/><path d="M8 13.5h8"/><path d="M10 8.5v7"/><path d="M14 8.5v7"/>',
  pdf: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M8 15h8"/><path d="M8 18h5"/>',
};

function getVaultFileIconSvg(filePath, { className = 'file-tree-icon' } = {}) {
  const kind = getVaultFileKind(filePath) ?? 'file';
  const key = ['canvas', 'drawio', 'plantuml', 'structurizr'].includes(kind) ? 'diagram' : kind;
  const content = FILE_ICON_PATHS[key] ?? FILE_ICON_PATHS.file;
  return `<svg class="${className}" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${content}</svg>`;
}

const MAX_VISIBLE_RESULTS = 30;
const NO_RECENT_FILE_RANK = Number.MAX_SAFE_INTEGER;
const FILE_RESULT_ID_PREFIX = 'quick-switcher-file-';
const TEXT_RESULT_ID_PREFIX = 'quick-switcher-text-';
export const FILE_FILTER_DEBOUNCE_MS = 8;

function compareFileMatches(left, right) {
  return right.match.score - left.match.score
    || left.recentRank - right.recentRank
    || right.modified - left.modified
    || (left.lowerPath < right.lowerPath ? -1 : left.lowerPath > right.lowerPath ? 1 : 0);
}

function mostRecentlyModified(entries, modifiedTimes, recentRanks) {
  const top = [];
  for (const { filePath } of entries) {
    const modified = modifiedTimes.get(filePath) ?? 0;
    const last = top[MAX_VISIBLE_RESULTS - 1];
    if (last && modified < last.modified) continue;

    const rank = recentRanks.get(filePath) ?? NO_RECENT_FILE_RANK;
    if (last && modified === last.modified && rank >= last.rank) continue;

    // Insert after ties so equal timestamps and ranks keep the original file order.
    const index = top.findIndex((item) => modified > item.modified
      || (modified === item.modified && rank < item.rank));
    top.splice(index === -1 ? top.length : index, 0, { filePath, modified, rank });
    if (top.length > MAX_VISIBLE_RESULTS) top.pop();
  }
  return top.map((entry) => entry.filePath);
}

function getRawFileName(filePath) {
  return String(filePath ?? '').split('/').pop() || String(filePath ?? '');
}

function getFileName(filePath) {
  return createFileSearchEntry(filePath).fileName;
}

function getDirPath(filePath) {
  const displayName = createFileSearchEntry(filePath).displayName;
  return displayName.includes('/') ? displayName.substring(0, displayName.lastIndexOf('/')) : '';
}

function splitMatchIndices(entry, indices = []) {
  const fileNameStart = entry.displayName.length - entry.fileName.length;
  return {
    dirPath: indices.filter((index) => index < fileNameStart),
    fileName: indices
      .filter((index) => index >= fileNameStart)
      .map((index) => index - fileNameStart),
  };
}

function appendHighlightedText(element, text, indices = []) {
  const matchedIndices = new Set(indices);
  let cursor = 0;

  while (cursor < text.length) {
    const matched = matchedIndices.has(cursor);
    let end = cursor + 1;
    while (end < text.length && matchedIndices.has(end) === matched) end += 1;

    const value = text.slice(cursor, end);
    if (matched) {
      const mark = document.createElement('mark');
      mark.textContent = value;
      element.append(mark);
    } else {
      element.append(value);
    }
    cursor = end;
  }
}

export class QuickSwitcherController {
  constructor({
    getFileList,
    getFileMetadata = () => [],
    getRelatedFiles = () => [],
    getRecentFiles = () => [],
    getSearchConfig = () => ({}),
    onFileSelect,
    onTextMatchSelect = null,
    searchDebounceMs = DEFAULT_SEARCH_DEBOUNCE_MS,
    searchText = null,
  }) {
    this.getFileList = getFileList;
    this.getFileMetadata = getFileMetadata;
    this.getRelatedFiles = getRelatedFiles;
    this.recentQueries = [];
    this.rows = [];
    this.getRecentFiles = getRecentFiles;
    this.getSearchConfig = getSearchConfig;
    this.onFileSelect = onFileSelect;
    this.onTextMatchSelect = onTextMatchSelect;
    this.searchDebounceMs = searchDebounceMs;
    this.searchText = searchText;

    this.overlay = document.getElementById('quickSwitcher');
    this.input = document.getElementById('quickSwitcherInput');
    this.resultsList = document.getElementById('quickSwitcherResults');
    this.hint = document.getElementById('quickSwitcherHint');
    this.scope = document.getElementById('quickSwitcherScope');
    this.textScope = this.scope?.textContent;
    this.caseSensitive = false;
    this.caseButton = document.getElementById('quickSwitcherMatchCase');
    this.modeTabs = Array.from(document.querySelectorAll?.('[data-qs-mode]') ?? []);
    const searchConfig = this.getSearchConfig?.() ?? {};
    const textTab = this.modeTabs.find((tab) => tab.dataset.qsMode === 'text');
    if (textTab && searchConfig.available === false) {
      textTab.disabled = true;
      textTab.setAttribute('title', searchConfig.unavailableReason || 'Text search is unavailable');
    }

    this.filteredFiles = [];
    this.fileMatches = new Map();
    this.fileMatchCount = 0;
    this.fileResultsTruncated = false;
    this.fileCorpus = [];
    this.fileCorpusByPath = new Map();
    this.lastFileListRef = null;
    this.lastFileMetadataRef = null;
    this.cachedModifiedTimes = new Map();
    this.lastRecentFilesRef = null;
    this.cachedRecentRanks = new Map();
    this.fileFilterTimer = null;
    this.selectedIndex = 0;
    this.selectedTextIndex = 0;
    this.isOpen = false;
    this.mode = 'files';
    this.textResults = null;
    this.textResultItems = [];
    this.textSearchRunner = new QuickSwitcherTextSearchRunner({
      debounceMs: this.searchDebounceMs,
    });
    this.blockingModalHandler = () => this.close();

    this.bindEvents();
  }

  bindEvents() {
    document.addEventListener?.('collabmd:close-custom-modals', this.blockingModalHandler);
    this.overlay?.addEventListener('close', () => {
      // A queued close event can arrive after the dialog has reopened.
      if (!this.overlay.open && this.isOpen) this.handleClose();
    });

    this.caseButton?.addEventListener('click', () => {
      this.setCaseSensitive(!this.caseSensitive);
      this.handleInput();
      this.input.focus();
    });

    const enabledTabs = this.modeTabs.filter((tab) => !tab.disabled);
    enabledTabs.forEach((tab, index) => {
      tab.addEventListener('click', () => {
        this.setMode(tab.dataset.qsMode, { preserveInput: true });
        this.input?.focus?.();
      });
      tab.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
          return;
        }

        event.preventDefault();
        const nextIndex = (index + (event.key === 'ArrowRight' ? 1 : -1) + enabledTabs.length)
          % enabledTabs.length;
        const nextTab = enabledTabs[nextIndex];
        this.setMode(nextTab.dataset.qsMode, { preserveInput: true });
        nextTab.focus();
      });
    });

    this.input?.addEventListener('input', () => {
      if (this.mode === 'text') {
        this.handleInput();
        return;
      }

      this.abortTextSearch();
      this.scheduleFileFilter();
    });

    this.input?.addEventListener('keydown', (e) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyC') {
        e.preventDefault();
        this.caseButton?.click();
        return;
      }
      if (this.fileFilterTimer !== null && this.mode !== 'text'
        && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab'].includes(e.key)) {
        this.filterFiles();
      }
      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          this.moveSelection(1);
          break;
        case 'ArrowUp':
          e.preventDefault();
          this.moveSelection(-1);
          break;
        case 'Enter':
          e.preventDefault();
          this.confirmSelection();
          break;
        case 'Tab':
          e.preventDefault();
          if (enabledTabs.length > 1 && !e.shiftKey) {
            const current = enabledTabs.findIndex((tab) => tab.dataset.qsMode === this.mode);
            this.setMode(enabledTabs[(current + 1) % enabledTabs.length].dataset.qsMode, { preserveInput: true });
          } else {
            this.moveSelection(e.shiftKey ? -1 : 1);
          }
          break;
      }
    });
  }

  handleClose() {
    clearTimeout(this.fileFilterTimer);
    this.fileFilterTimer = null;
    this.abortTextSearch();
    this.isOpen = false;
    this.input?.setAttribute('aria-expanded', 'false');
    this.input.value = '';
    this.resultsList.innerHTML = '';
    this.setActiveDescendant('');
  }

  open() {
    if (!this.overlay || this.overlay.open) return;

    this.isOpen = true;
    this.input.value = '';
    this.selectedIndex = 0;
    this.selectedTextIndex = 0;
    this.setMode(this.modeTabs[0]?.dataset.qsMode ?? 'files', { preserveInput: true });
    this.overlay.showModal();
    this.input?.setAttribute('aria-expanded', 'true');
  }

  close() {
    this.handleClose();
    if (this.overlay?.open) {
      this.overlay.close();
    }
  }

  toggle() {
    if (this.overlay?.open) {
      this.close();
    } else {
      this.open();
    }
  }

  setCaseSensitive(enabled) {
    this.caseSensitive = enabled;
    this.caseButton?.setAttribute('aria-pressed', String(enabled));
  }

  setMode(mode = 'files', { preserveInput = false } = {}) {
    const textTab = this.modeTabs.find((tab) => tab.dataset.qsMode === 'text');
    const normalizedMode = mode === 'all' || (mode === 'text' && !textTab?.disabled) ? mode : 'files';
    this.mode = normalizedMode;
    this.selectedIndex = 0;
    this.selectedTextIndex = 0;

    if (!preserveInput && this.input) {
      this.input.value = '';
    }

    this.modeTabs.forEach((tab) => {
      const isActive = tab.dataset.qsMode === normalizedMode;
      tab.classList.toggle('active', isActive);
      tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
      tab.setAttribute('tabindex', isActive ? '0' : '-1');
    });

    if (this.scope && normalizedMode === 'text') {
      this.scope.textContent = this.textScope;
      this.scope.classList.remove('hidden');
      this.scope.setAttribute('aria-hidden', 'false');
    }

    if (this.input) {
      const label = {
        all: this.getSearchConfig().available ? 'Search files, headings and text' : 'Search files and headings',
        files: 'Search files',
        text: 'Search text in files',
      }[normalizedMode];
      this.input.placeholder = `${label}...`;
      this.input.setAttribute('aria-label', label);
    }

    this.handleInput();
  }

  handleInput() {
    if (this.mode === 'text') {
      this.scheduleTextSearch();
      return;
    }

    this.abortTextSearch();
    this.filterFiles();
  }

  scheduleFileFilter() {
    clearTimeout(this.fileFilterTimer);
    this.fileFilterTimer = setTimeout(() => {
      this.fileFilterTimer = null;
      if (this.isOpen && this.mode !== 'text') {
        this.filterFiles();
      }
    }, FILE_FILTER_DEBOUNCE_MS);
  }

  filterFiles() {
    clearTimeout(this.fileFilterTimer);
    this.fileFilterTimer = null;
    this.resultsList?.setAttribute('aria-busy', 'false');
    const query = searchTextCase(this.input?.value.trim() ?? '', this.caseSensitive).replace(/\s+/gu, ' ');
    const words = searchKeywords(query);
    const phrase = words.length === 1 && query.includes(' ');
    if (this.scope) {
      this.scope.classList.toggle('hidden', !phrase);
      this.scope.setAttribute('aria-hidden', String(!phrase));
      if (phrase) this.scope.textContent = `Searching as a phrase. Use up to ${MAX_SEARCH_KEYWORDS} distinct words to match in any order.`;
    }
    const allFiles = this.getFileList?.() ?? [];
    if (allFiles !== this.lastFileListRef) {
      this.lastFileListRef = allFiles;
      this.fileCorpus = allFiles.map((filePath) => createFileSearchEntry(filePath));
      this.fileCorpusByPath = new Map(this.fileCorpus.map((entry) => [entry.filePath, entry]));
    }

    this.fileMatches.clear();
    const fileMetadata = this.getFileMetadata?.() ?? [];
    if (fileMetadata !== this.lastFileMetadataRef) {
      this.lastFileMetadataRef = fileMetadata;
      this.cachedModifiedTimes = new Map(
        (Array.isArray(fileMetadata) ? fileMetadata : []).map((entry) => [
          entry?.path,
          Number.isFinite(Number(entry?.mtimeMs)) ? Number(entry.mtimeMs) : 0,
        ]),
      );
    }
    const modifiedTimes = this.cachedModifiedTimes;
    const recentFiles = this.getRecentFiles?.() ?? [];
    if (recentFiles !== this.lastRecentFilesRef) {
      this.lastRecentFilesRef = recentFiles;
      this.cachedRecentRanks = new Map(
        (Array.isArray(recentFiles) ? recentFiles : []).map((filePath, index) => [filePath, index]),
      );
    }
    const recentRanks = this.cachedRecentRanks;
    if (!query) {
      this.filteredFiles = mostRecentlyModified(this.fileCorpus, modifiedTimes, recentRanks);
      this.fileMatchCount = this.fileCorpus.length;
    } else {
      const ranked = [];
      this.fileMatchCount = 0;
      for (const entry of this.fileCorpus) {
        const match = matchSwitcherFile(entry, query, words, this.caseSensitive);
        if (!match) continue;
        this.fileMatchCount++;
        insertRankedMatch(ranked, {
          filePath: entry.filePath,
          lowerPath: entry.lowerPath,
          recentRank: recentRanks.get(entry.filePath) ?? NO_RECENT_FILE_RANK,
          modified: modifiedTimes.get(entry.filePath) ?? 0,
          match,
        }, compareFileMatches, MAX_VISIBLE_RESULTS);
      }
      for (const { filePath, match } of ranked) this.fileMatches.set(filePath, match);
      this.filteredFiles = ranked.map((entry) => entry.filePath);
    }

    this.fileResultsTruncated = this.fileMatchCount > MAX_VISIBLE_RESULTS;
    this.selectedIndex = 0;
    this.rows = this.filteredFiles.map((file) => ({ file }));
    if (this.mode === 'all') {
      if (query) {
        this.rows = this.rows.slice(0, 8).map((row) => ({ ...row, section: 'Files' }));
      } else {
        this.rows = this.suggestions();
      }
    }
    this.renderResults(query);
    if (this.mode === 'all' && query.length >= 2) this.searchAll(query);
  }

  suggestions() {
    const rows = [];
    const seen = new Set();
    const addFiles = (paths, section, limit) => {
      for (const file of paths) {
        if (seen.has(file) || !this.fileCorpusByPath.has(file)) continue;
        seen.add(file);
        rows.push({ file, section });
        if (--limit === 0) break;
      }
    };
    addFiles(this.cachedRecentRanks.keys(), 'Recently opened', 4);
    for (const recent of this.recentQueries) rows.push({ ...recent, section: 'Recent searches' });
    addFiles(this.getRelatedFiles(), 'Related to this document', 4);
    addFiles(this.filteredFiles, 'Recently modified', MAX_VISIBLE_RESULTS - rows.length);
    return rows;
  }

  searchAll(query) {
    this.textSearchRunner.schedule({
      query,
      searchConfig: { available: true },
      isActive: () => this.isOpen && this.mode === 'all',
      searchText: (payload) => this.searchText({ ...payload, mode: 'all', caseSensitive: this.caseSensitive }),
      onState: (message) => {
        this.resultsList.setAttribute('aria-busy', String(message === 'Searching...'));
        this.hint.textContent = message;
        this.hint.classList.remove('hidden');
      },
      onResults: (result) => {
        this.resultsList.setAttribute('aria-busy', 'false');
        const headings = result.headings ?? [];
        const byRank = (a, b) => (b.score ?? 0) - (a.score ?? 0)
          || (this.cachedRecentRanks.get(a.file) ?? NO_RECENT_FILE_RANK) - (this.cachedRecentRanks.get(b.file) ?? NO_RECENT_FILE_RANK)
          || (this.cachedModifiedTimes.get(b.file) ?? 0) - (this.cachedModifiedTimes.get(a.file) ?? 0)
          || a.file.localeCompare(b.file);
        const headingLimit = result.files?.length ? 8 : MAX_VISIBLE_RESULTS - this.rows.length;
        const visible = headings.toSorted(byRank).slice(0, headingLimit);
        this.rows.push(...visible.map((match) => ({ ...match, section: 'Headings' })));
        const headingLines = new Set(visible.map((match) => JSON.stringify([match.file, match.line])));
        const content = [];
        for (const group of result.files ?? []) {
          const snippet = group.snippets.find((item) => !headingLines.has(JSON.stringify([group.file, item.line])));
          if (!snippet) continue;
          content.push({
            ...snippet, file: group.file, kind: group.kind, section: 'Content',
            matchLength: snippet.matchEnd - snippet.matchStart,
          });
        }
        const remaining = MAX_VISIBLE_RESULTS - this.rows.length;
        this.rows.push(...content.sort(byRank).slice(0, remaining));
        this.renderResults(query);
        if (result.contentUnavailable || result.truncated || headings.length > headingLimit || content.length > remaining) {
          this.hint.textContent = result.contentUnavailable
            ? 'Content search unavailable. Showing files and headings.'
            : 'Showing top results. Add a keyword to narrow your search.';
          this.hint.classList.remove('hidden');
        }
      },
    });
  }

  renderResults(query) {
    if (!this.resultsList) return;
    this.resultsList.innerHTML = '';

    if (this.rows.length === 0) {
      this.setActiveDescendant('');
      if (this.hint) {
        this.hint.textContent = query ? 'No matches found' : 'No files in vault';
        this.hint.classList.remove('hidden');
      }
      return;
    }

    if (this.hint) {
      let hint = '';
      if (this.mode === 'all') {
        if (query && this.filteredFiles.length > 8) hint = 'More filename matches in Files';
      } else if (this.fileResultsTruncated) {
        hint = query
          ? `Showing the top ${MAX_VISIBLE_RESULTS} of ${this.fileMatchCount} matches. Refine the query to narrow results.`
          : `Showing the first ${MAX_VISIBLE_RESULTS} of ${this.fileMatchCount} files.`;
      }
      this.hint.textContent = hint;
      this.hint.classList.toggle('hidden', !hint);
    }

    const fragment = document.createDocumentFragment();

    this.rows.forEach(({ file: filePath, section, text, line, query: recent }, index) => {
      if (section && section !== this.rows[index - 1]?.section) {
        const label = document.createElement('div');
        label.className = 'qs-section';
        label.setAttribute('role', 'presentation');
        label.textContent = section;
        fragment.append(label);
      }
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'qs-result-item';
      if (index === this.selectedIndex) {
        item.classList.add('selected');
      }
      item.id = `${FILE_RESULT_ID_PREFIX}${index}`;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', index === this.selectedIndex ? 'true' : 'false');
      item.dataset.index = String(index);

      if (recent) {
        const { mode, caseSensitive } = this.rows[index];
        const name = document.createElement('span');
        name.className = 'qs-result-name';
        name.textContent = `↶  ${recent}`;
        const detail = document.createElement('span');
        detail.className = 'qs-text-count';
        detail.textContent = `${mode === 'all' ? 'All' : mode === 'files' ? 'Files' : 'Text'}${caseSensitive ? ' · Aa' : ''}`;
        item.append(name, detail);
      } else {
        this.appendFile(item, filePath, line ? text : null, query, line);
      }

      item.addEventListener('click', () => {
        this.selectedIndex = index;
        this.confirmSelection();
      });

      item.addEventListener('mousemove', () => {
        if (this.selectedIndex === index) return;
        this.selectedIndex = index;
        this.updateSelection();
      });
      fragment.append(item);
    });

    this.resultsList.appendChild(fragment);
    this.updateSelection();
  }

  appendFile(item, filePath, text, query, line) {
    const corpusEntry = this.fileCorpusByPath.get(filePath);
    const fileName = getRawFileName(filePath);
    const dirPath = corpusEntry ? corpusEntry.dirPath : getDirPath(filePath);
    // A heading or content result may come from outside the top filename matches.
    const match = this.fileMatches.get(filePath)
      ?? (line && corpusEntry ? matchSwitcherFile(corpusEntry, query, searchKeywords(query), this.caseSensitive) : null);
    const matchIndices = corpusEntry ? splitMatchIndices(corpusEntry, match?.indices) : { dirPath: [], fileName: [] };

    const svg = getVaultFileIconSvg(filePath, { className: 'qs-result-icon' });
    item.append(document.createRange().createContextualFragment(svg));
    const name = document.createElement('span');
    name.className = 'qs-result-name';
    appendHighlightedText(name, fileName, matchIndices.fileName);
    item.append(name);

    if (dirPath) {
      const path = document.createElement('span');
      path.className = 'qs-result-path';
      path.title = dirPath;
      appendHighlightedText(path, dirPath, matchIndices.dirPath);
      item.append(path);
    }

    const modified = this.cachedModifiedTimes.get(filePath);
    if (modified && this.mode === 'all' && !text) {
      const date = document.createElement('span');
      date.className = 'qs-text-count';
      date.textContent = new Date(modified).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      date.title = `Modified ${new Date(modified).toLocaleString()}`;
      item.append(date);
    }

    if (text) {
      item.classList.add('qs-with-excerpt');
      const excerpt = document.createElement('span');
      excerpt.className = 'qs-text-snippet';
      const indices = [];
      for (const word of searchKeywords(query)) {
        for (const match of text.matchAll(literalPattern(word, this.caseSensitive))) {
          for (let i = 0; i < match[0].length; i++) indices.push(match.index + i);
        }
      }
      excerpt.append(`L${line} · `);
      appendHighlightedText(excerpt, text, indices);
      item.append(excerpt);
    }
  }

  abortTextSearch({ invalidate = true } = {}) {
    this.textSearchRunner.abort({ invalidate });
  }

  scheduleTextSearch() {
    const query = this.input?.value.trim() ?? '';
    const searchConfig = this.getSearchConfig?.() ?? {};

    this.textResults = null;
    this.textResultItems = [];
    this.textSearchRunner.schedule({
      isActive: () => this.isOpen && this.mode === 'text',
      onResults: (result, searchedQuery) => {
        this.textResults = result;
        this.textResultItems = flattenTextResults(result);
        this.selectedTextIndex = 0;
        this.renderTextResults(searchedQuery);
      },
      onState: (message) => this.renderTextState(message),
      query,
      searchConfig,
      searchText: this.searchText && ((payload) => this.searchText({ ...payload, caseSensitive: this.caseSensitive })),
    });
  }

  renderTextState(message) {
    if (!this.resultsList) return;
    this.resultsList.innerHTML = '';
    this.resultsList.setAttribute('aria-busy', message === 'Searching...' ? 'true' : 'false');
    this.setActiveDescendant('');
    if (this.hint) {
      this.hint.textContent = message;
      this.hint.classList.remove('hidden');
    }
  }

  renderTextResults(query = '') {
    if (!this.resultsList) return;
    this.resultsList.innerHTML = '';
    this.resultsList.setAttribute('aria-busy', 'false');

    if (!this.textResults?.files?.length || this.textResultItems.length === 0) {
      this.setActiveDescendant('');
      this.renderTextState(query ? 'No text matches found' : 'Type to search file text');
      return;
    }

    if (this.hint) {
      const hint = this.textResults.truncated
        ? `Showing partial results: ${this.textResults.files.length} files and ${formatMatchCount(this.textResults.matchCount, { truncated: true })}. Refine the query to narrow results.`
        : '';
      this.hint.textContent = hint;
      this.hint.classList.toggle('hidden', !hint);
    }

    const fragment = document.createDocumentFragment();
    let flatIndex = 0;

    this.textResults.files.forEach((fileGroup) => {
      const group = document.createElement('section');
      group.className = 'qs-text-group';
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', fileGroup.file);

      const header = document.createElement('div');
      header.className = 'qs-text-group-header';
      [
        ['qs-text-file-name', getFileName(fileGroup.file)],
        ['qs-text-file-meta', getDirPath(fileGroup.file)],
        ['qs-text-count', formatMatchCount(fileGroup.matchCount, { truncated: fileGroup.truncated })],
      ].forEach(([className, text]) => {
        const span = document.createElement('span');
        span.className = className;
        span.textContent = text;
        header.append(span);
      });
      group.appendChild(header);

      (fileGroup.snippets ?? []).forEach((snippet) => {
        const itemIndex = flatIndex;
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'qs-text-item';
        if (itemIndex === this.selectedTextIndex) {
          item.classList.add('selected');
        }
        item.id = `${TEXT_RESULT_ID_PREFIX}${itemIndex}`;
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', itemIndex === this.selectedTextIndex ? 'true' : 'false');
        item.dataset.textIndex = String(itemIndex);
        const line = document.createElement('span');
        line.className = 'qs-text-line';
        line.textContent = `L${snippet.line ?? 1}`;
        const snippetText = document.createElement('span');
        snippetText.className = 'qs-text-snippet';
        this.appendHighlightedSnippet(snippetText, snippet);
        item.append(line, snippetText);
        item.addEventListener('click', () => {
          this.selectedTextIndex = itemIndex;
          this.confirmSelection();
        });
        item.addEventListener('mouseenter', () => {
          this.selectedTextIndex = itemIndex;
          this.updateSelection();
        });
        group.appendChild(item);
        flatIndex += 1;
      });

      fragment.appendChild(group);
    });

    this.resultsList.appendChild(fragment);
    this.updateSelection();
  }

  appendHighlightedSnippet(element, snippet = {}) {
    const text = String(snippet.text ?? '');
    const start = Math.min(Math.max(Number(snippet.matchStart) || 0, 0), text.length);
    const end = Math.min(Math.max(Number(snippet.matchEnd) || start, start), text.length);
    element.append(text.slice(0, start));
    const mark = document.createElement('mark');
    mark.textContent = text.slice(start, end);
    element.append(mark, text.slice(end));
  }

  moveSelection(delta) {
    if (this.fileFilterTimer !== null && this.mode !== 'text') this.filterFiles();
    if (this.mode === 'text') {
      if (this.textResultItems.length === 0) return;
      this.selectedTextIndex = (this.selectedTextIndex + delta + this.textResultItems.length) % this.textResultItems.length;
      this.updateSelection();
      return;
    }

    if (this.rows.length === 0) return;
    this.selectedIndex = (this.selectedIndex + delta + this.rows.length) % this.rows.length;
    this.updateSelection();
  }

  updateSelection() {
    if (!this.resultsList) return;

    const isTextMode = this.mode === 'text';
    const selectedIndex = isTextMode ? this.selectedTextIndex : this.selectedIndex;
    const items = this.resultsList.querySelectorAll(isTextMode ? '.qs-text-item' : '.qs-result-item');
    items.forEach((item, i) => {
      const isSelected = i === selectedIndex;
      item.classList.toggle('selected', isSelected);
      item.setAttribute('aria-selected', isSelected ? 'true' : 'false');
    });

    items[selectedIndex]?.scrollIntoView({ block: 'nearest' });
    this.setActiveDescendant(items[selectedIndex]?.id ?? '');
  }

  setActiveDescendant(id = '') {
    this.input?.setAttribute('aria-activedescendant', id);
  }

  rememberQuery() {
    const query = this.input.value.trim();
    if (!query || query.length > 120) return;
    const { mode, caseSensitive } = this;
    const others = this.recentQueries.filter((item) => (
      item.query !== query || item.mode !== mode || item.caseSensitive !== caseSensitive
    ));
    this.recentQueries = [{ query, mode, caseSensitive }, ...others].slice(0, 3);
  }

  confirmSelection() {
    if (this.mode === 'text') {
      const match = this.textResultItems[this.selectedTextIndex];
      if (match) {
        this.rememberQuery();
        this.close({ restoreFocus: false });
        this.onTextMatchSelect?.(match);
      }
      return;
    }

    const row = this.rows[this.selectedIndex];
    if (!row) return;
    if (row.query) {
      this.input.value = row.query;
      this.setCaseSensitive(row.caseSensitive);
      this.setMode(row.mode, { preserveInput: true });
      this.input.focus();
      return;
    }
    this.rememberQuery();
    this.close();
    if (row.line) this.onTextMatchSelect?.(row);
    else this.onFileSelect?.(row.file);
  }
}

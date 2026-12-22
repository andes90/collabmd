import { autocompletion, closeBrackets, closeBracketsKeymap, closeCompletion } from '@codemirror/autocomplete';
import {
  cursorDocEnd,
  defaultKeymap,
  indentLess,
  indentMore,
  indentWithTab,
} from '@codemirror/commands';
import { html } from '@codemirror/lang-html';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { yaml } from '@codemirror/lang-yaml';
import {
  bracketMatching,
  defaultHighlightStyle,
  ensureSyntaxTree,
  foldGutter,
  foldKeymap,
  foldService,
  forceParsing,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
  syntaxTree,
} from '@codemirror/language';
import {
  findNext,
  getSearchQuery,
  highlightSelectionMatches,
  openSearchPanel,
  searchKeymap,
  searchPanelOpen,
} from '@codemirror/search';
import { Compartment, EditorSelection, EditorState, Prec, StateEffect, StateField } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import {
  Decoration,
  EditorView,
  WidgetType,
  crosshairCursor,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';

import { LARGE_DOCUMENT_CHAR_THRESHOLD } from '../domain/document-size.js';
import {
  isBaseFilePath,
  isHtmlFilePath,
  isMarkdownFilePath,
  isMermaidFilePath,
  isPlantUmlFilePath,
  isStructurizrFilePath,
} from '../../domain/file-kind.js';
import { resolveExactTextChanges } from '../../domain/exact-text-edits.js';
import { normalizeCommentQuote } from '../../domain/comment-threads.js';
import { formatDocumentText } from '../domain/document-formatter.js';
import { applyMarkdownAction, markdownCommands, selectionMarks } from './markdown-commands.js';
import { codeLanguage } from '../domain/code-languages.js';
import { PreviewCodeHighlighting } from './preview-code-highlighting.js';
import { PreviewEditor } from './preview-editor.js';
import { PreviewSourceEditor } from './preview-source-editor.js';
import { mermaidLanguage } from '../domain/mermaid-language.js';
import { wikiLinkCompletions, wikiLinkSuggestions } from '../domain/wiki-link-completions.js';
import { plantUmlLanguage } from '../domain/plantuml-language.js';
import { structurizrLanguage } from '../domain/structurizr-language.js';
import { handleImagePasteEvent } from './editor-paste-utils.js';

const lightSyntaxTheme = syntaxHighlighting(defaultHighlightStyle);
const markdownSyntax = syntaxHighlighting(HighlightStyle.define([
  { tag: tags.heading, class: 'cm-markdown-heading' },
  { tag: tags.processingInstruction, class: 'cm-markdown-mark' },
], { scope: markdownLanguage }));
const pairedMatchingBracketMark = Decoration.mark({ class: 'cm-matchingBracket cm-matchingBracket-paired' });
const nonmatchingBracketMark = Decoration.mark({ class: 'cm-nonmatchingBracket' });
const remoteUpdateMark = Decoration.mark({ class: 'cm-remoteUpdateFlash' });
const REMOTE_UPDATE_FLASH_DURATION_MS = 1350;
const REMOTE_UPDATE_CARET_MAX_LENGTH = 160;
const RECENT_LOCAL_INPUT_WINDOW_MS = 900;
const TASK_LIST_MARKER_PATTERN = /^(\s*(?:>\s*)*(?:[-+*]|\d+[.)])\s+\[)( |x|X)(\])(\s.*)?$/;

function getEditorLineClientRect(editorView, position) {
  const lineBlock = editorView.lineBlockAt(position);
  const scrollerRect = editorView.scrollDOM.getBoundingClientRect();
  const contentRect = editorView.contentDOM.getBoundingClientRect();
  const left = contentRect.left;
  const right = Math.max(contentRect.right, scrollerRect.right - 8);
  const top = editorView.documentTop + lineBlock.top;

  return {
    bottom: top + lineBlock.height,
    height: lineBlock.height,
    left,
    right,
    top,
    width: Math.max(right - left, 0),
  };
}

function openSearchPanelPreservingViewport(view, scheduleFrame) {
  const scrollTop = view.scrollDOM.scrollTop;
  const selection = view.state.selection;
  const applied = openSearchPanel(view);

  if (applied) {
    scheduleFrame('search-viewport', () => {
      if (view.dom.isConnected && view.state.selection.eq(selection)) {
        view.scrollDOM.scrollTop = scrollTop;
      }
    });
  }

  return applied;
}

function getSearchQueryKey(query) {
  return JSON.stringify([query.search, query.caseSensitive, query.regexp, query.wholeWord]);
}

function createSearchNavigationListener(scheduleFrame) {
  let lastQueryKey = '';
  let panelWasOpen = false;

  return EditorView.updateListener.of((update) => {
    const panelOpen = searchPanelOpen(update.state);
    const query = getSearchQuery(update.state);
    const queryKey = getSearchQueryKey(query);
    const shouldReveal = panelOpen
      && query.valid
      && (!panelWasOpen || queryKey !== lastQueryKey);

    panelWasOpen = panelOpen;
    lastQueryKey = queryKey;

    if (!shouldReveal) {
      return;
    }

    scheduleFrame('search-reveal', () => {
      if (!update.view.dom.isConnected) {
        return;
      }

      const currentQuery = getSearchQuery(update.view.state);
      if (
        !searchPanelOpen(update.view.state)
        || !currentQuery.valid
        || getSearchQueryKey(currentQuery) !== queryKey
      ) {
        return;
      }

      const searchInput = update.view.dom.querySelector('.cm-search input[name="search"]');
      const inputSelection = searchInput === update.view.root.activeElement && searchInput
        ? { end: searchInput.selectionEnd, start: searchInput.selectionStart }
        : null;
      findNext(update.view);
      if (inputSelection && searchInput?.setSelectionRange) {
        searchInput.setSelectionRange(inputSelection.start, inputSelection.end);
      }
    });
  });
}

const EDITOR_COMMANDS = Object.freeze({
  cursorDocEnd,
  indentLess,
  indentMore,
  openSearch: openSearchPanelPreservingViewport,
});

class RemoteUpdateCaretWidget extends WidgetType {
  toDOM() {
    const element = document.createElement('span');
    element.className = 'cm-remoteUpdateCaretWidget';
    element.setAttribute('aria-hidden', 'true');
    return element;
  }

  ignoreEvent() {
    return true;
  }
}

const addRemoteUpdateFlashEffect = StateEffect.define();
const clearRemoteUpdateFlashEffect = StateEffect.define();
const remoteUpdateFlashField = StateField.define({
  create: () => Decoration.none,
  update(decorations, transaction) {
    let nextDecorations = decorations.map(transaction.changes);

    transaction.effects.forEach((effect) => {
      if (effect.is(clearRemoteUpdateFlashEffect)) {
        nextDecorations = Decoration.none;
        return;
      }

      if (effect.is(addRemoteUpdateFlashEffect)) {
        const { from, showCaret, to } = effect.value;
        const nextRanges = [];
        if (to > from) {
          nextRanges.push(remoteUpdateMark.range(from, to));
        }
        if (showCaret) {
          nextRanges.push(Decoration.widget({
            side: -1,
            widget: new RemoteUpdateCaretWidget(),
          }).range(from));
        }
        nextDecorations = nextRanges.length > 0
          ? Decoration.set(nextRanges, true)
          : Decoration.none;
      }
    });

    return nextDecorations;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const commentHighlightDecorateEffect = StateEffect.define();
const COMMENT_HIGHLIGHT_COLOR_RE = /^#[\da-f]{3,8}$/iu;

function commentHighlightMark(color) {
  return Decoration.mark({
    class: 'cm-comment-highlight',
    ...(COMMENT_HIGHLIGHT_COLOR_RE.test(String(color ?? ''))
      ? { attributes: { style: `--comment-highlight-color: ${color};` } }
      : {}),
  });
}

const commentHighlightField = StateField.define({
  create: () => Decoration.none,
  update(decorations, transaction) {
    let nextDecorations = decorations.map(transaction.changes);

    for (const effect of transaction.effects) {
      if (!effect.is(commentHighlightDecorateEffect)) {
        continue;
      }
      const ranges = [];
      for (const { color, from, to } of effect.value) {
        if (Number.isSafeInteger(from) && Number.isSafeInteger(to) && to > from) {
          ranges.push(commentHighlightMark(color).range(from, to));
        }
      }
      nextDecorations = ranges.length > 0 ? Decoration.set(ranges, true) : Decoration.none;
    }

    return nextDecorations;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function isBracketBeforeCaret(range, state) {
  return state.selection.ranges.some((selectionRange) =>
    selectionRange.empty && range.to === selectionRange.head
  );
}

function renderBracketMatch(match, state) {
  const decorations = [];

  if (!match.matched) {
    decorations.push(nonmatchingBracketMark.range(match.start.from, match.start.to));
    if (match.end) {
      decorations.push(nonmatchingBracketMark.range(match.end.from, match.end.to));
    }
    return decorations;
  }

  const shouldHideStartBracket = isBracketBeforeCaret(match.start, state);
  const shouldHideEndBracket = match.end ? isBracketBeforeCaret(match.end, state) : false;

  if (!shouldHideStartBracket) {
    decorations.push(pairedMatchingBracketMark.range(match.start.from, match.start.to));
  }
  if (match.end && !shouldHideEndBracket) {
    decorations.push(pairedMatchingBracketMark.range(match.end.from, match.end.to));
  }

  return decorations;
}

function createEditorTheme(theme) {
  const selectionBackground = theme === 'dark'
    ? 'oklch(from var(--color-primary) l c h / 0.4)'
    : 'oklch(from var(--color-primary) l c h / 0.26)';
  const caretColor = theme === 'dark'
    ? 'color-mix(in oklab, var(--color-primary) 78%, white)'
    : 'color-mix(in oklab, var(--color-primary) 84%, black)';
  const bracketPairBackground = theme === 'dark'
    ? 'oklch(from var(--color-primary) l c h / 0.2)'
    : 'oklch(from var(--color-primary) l c h / 0.12)';
  const bracketPairOutline = theme === 'dark'
    ? 'oklch(from var(--color-primary) calc(l + 0.08) c h / 0.85)'
    : 'oklch(from var(--color-primary) calc(l - 0.04) c h / 0.7)';
  const nonmatchingBracketBackground = theme === 'dark'
    ? 'oklch(from var(--color-error) l c h / 0.12)'
    : 'oklch(from var(--color-error) l c h / 0.1)';
  const nonmatchingBracketOutline = theme === 'dark'
    ? 'oklch(from var(--color-error) calc(l + 0.08) c h / 0.8)'
    : 'oklch(from var(--color-error) calc(l - 0.04) c h / 0.7)';

  return EditorView.theme({
    '&': {
      backgroundColor: 'var(--color-bg)',
      color: 'var(--color-text)',
    },
    '.cm-content': {
      caretColor,
      fontFamily: 'var(--font-mono)',
      padding: 'var(--editor-block-padding, var(--space-4)) 0',
    },
    '.cm-cursor, .cm-dropCursor': {
      borderLeftColor: caretColor,
      borderLeftWidth: '3px',
      marginLeft: '-1px',
    },
    '.cm-foldPlaceholder': {
      backgroundColor: 'var(--color-surface-dynamic)',
      border: 'none',
      color: 'var(--color-text-muted)',
    },
    '.cm-gutters': {
      backgroundColor: 'var(--color-surface)',
      borderRight: '1px solid var(--color-divider)',
      color: 'var(--color-text-muted)',
      minWidth: '44px',
    },
    '.cm-line': {
      padding: '0 16px',
    },
    '.cm-activeLine': {
      backgroundColor: 'var(--surface-accent-subtle)',
    },
    '&:has(.cm-selectionBackground) .cm-activeLine': {
      backgroundColor: 'transparent',
      boxShadow: 'none',
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'var(--surface-accent-subtle)',
      color: 'var(--color-primary)',
    },
    '.cm-matchingBracket': {
      borderRadius: '2px',
      color: 'inherit',
    },
    '.cm-matchingBracket.cm-matchingBracket-paired': {
      backgroundColor: bracketPairBackground,
      outline: `1px solid ${bracketPairOutline}`,
    },
    '.cm-nonmatchingBracket': {
      backgroundColor: nonmatchingBracketBackground,
      outline: `1px solid ${nonmatchingBracketOutline}`,
      borderRadius: '2px',
    },
    '.cm-selectionMatch': {
      backgroundColor: 'var(--color-primary-highlight)',
    },
    '.cm-remoteUpdateFlash': {
      animation: 'collabmd-remote-update-flash 1.35s ease-out',
      backgroundColor: theme === 'dark'
        ? 'oklch(from var(--color-primary) l c h / 0.22)'
        : 'oklch(from var(--color-primary) l c h / 0.16)',
      borderRadius: '3px',
      boxShadow: `0 0 0 1px ${theme === 'dark'
        ? 'oklch(from var(--color-primary) calc(l + 0.05) c h / 0.26)'
        : 'oklch(from var(--color-primary) calc(l - 0.04) c h / 0.2)'}`,
    },
    '.cm-remoteUpdateCaretWidget': {
      animation: 'collabmd-remote-update-caret 1s ease-out',
      backgroundColor: 'transparent',
      borderLeft: `2px solid ${theme === 'dark'
        ? 'color-mix(in oklab, var(--color-primary) 78%, white)'
        : 'color-mix(in oklab, var(--color-primary) 84%, black)'}`,
      borderRadius: '999px',
      boxShadow: `0 0 0 1px ${theme === 'dark'
        ? 'oklch(from var(--color-primary) calc(l + 0.06) c h / 0.22)'
        : 'oklch(from var(--color-primary) calc(l - 0.04) c h / 0.16)'}`,
      display: 'inline-block',
      height: '1.2em',
      marginLeft: '-1px',
      marginRight: '-1px',
      pointerEvents: 'none',
      transformOrigin: 'center bottom',
      verticalAlign: 'text-bottom',
      width: '0',
    },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
      backgroundColor: selectionBackground,
    },
    '@keyframes collabmd-remote-update-flash': {
      '0%': {
        backgroundColor: theme === 'dark'
          ? 'oklch(from var(--color-primary) l c h / 0.34)'
          : 'oklch(from var(--color-primary) l c h / 0.26)',
      },
      '100%': {
        backgroundColor: theme === 'dark'
          ? 'oklch(from var(--color-primary) l c h / 0)'
          : 'oklch(from var(--color-primary) l c h / 0)',
      },
    },
    '@keyframes collabmd-remote-update-caret': {
      '0%': {
        boxShadow: `0 0 0 1px ${theme === 'dark'
          ? 'oklch(from var(--color-primary) calc(l + 0.08) c h / 0.34)'
          : 'oklch(from var(--color-primary) calc(l - 0.04) c h / 0.24)'}`,
        opacity: '0',
        transform: 'translateY(0.2em) scaleY(0.7)',
      },
      '18%': {
        opacity: '1',
        transform: 'translateY(0) scaleY(1)',
      },
      '72%': {
        opacity: '1',
        transform: 'translateY(0) scaleY(1)',
      },
      '100%': {
        boxShadow: `0 0 0 1px ${theme === 'dark'
          ? 'oklch(from var(--color-primary) calc(l + 0.08) c h / 0)'
          : 'oklch(from var(--color-primary) calc(l - 0.04) c h / 0)'}`,
        opacity: '0',
        transform: 'translateY(-0.05em) scaleY(0.9)',
      },
    },
  }, { dark: theme === 'dark' });
}

const MARKDOWN_HEADING_NODE_PATTERN = /^(?:ATX|Setext)Heading(\d)$/;

const markdownHeadingFoldService = Prec.high(foldService.of((state, lineStart, lineEnd) => {
  // The gutter asks about every visible line. Let background parsing advance large files.
  const tree = state.doc.length >= LARGE_DOCUMENT_CHAR_THRESHOLD
    ? syntaxTree(state)
    : ensureSyntaxTree(state, state.doc.length, 50) ?? syntaxTree(state);
  if (lineEnd > tree.length) return null;
  for (let node = tree.resolveInner(lineEnd, -1); node; node = node.parent) {
    if (node.from < lineStart) break;
    const level = Number(MARKDOWN_HEADING_NODE_PATTERN.exec(node.name)?.[1]);
    if (!level) continue;
    let last = node;
    for (let next = last.nextSibling; next; next = last.nextSibling) {
      const nextLevel = Number(MARKDOWN_HEADING_NODE_PATTERN.exec(next.name)?.[1]);
      if (nextLevel && nextLevel <= level) break;
      last = next;
    }
    // A partial tree can end in the middle of this section.
    if (!last.nextSibling && tree.length < state.doc.length && node.parent?.to === tree.length) return null;
    return last.to > lineEnd ? { from: lineEnd, to: last.to } : null;
  }
  return null;
}));

export function createLanguageExtension(filePath) {
  if (isHtmlFilePath(filePath)) {
    return html();
  }

  if (isMermaidFilePath(filePath)) {
    return mermaidLanguage;
  }

  if (isPlantUmlFilePath(filePath)) {
    return plantUmlLanguage;
  }

  if (isStructurizrFilePath(filePath)) {
    return structurizrLanguage;
  }

  if (isBaseFilePath(filePath)) {
    return yaml();
  }

  const { language, support } = markdown({ base: markdownLanguage, codeLanguages: codeLanguage });
  // The default heading service would offer a truncated fold when ours returns null.
  return [language, support.filter((extension) => extension.facet !== foldService), markdownHeadingFoldService];
}

function getSelectionBounds(selection) {
  return {
    from: Math.min(...selection.ranges.map((range) => Math.min(range.from, range.to))),
    to: Math.max(...selection.ranges.map((range) => Math.max(range.from, range.to))),
  };
}

export class EditorViewAdapter {
  constructor({
    editorContainer,
    getFileList,
    initialTheme,
    lineInfoElement,
    lineWrappingEnabled = true,
    vimModeEnabled = false,
    onDocChanged = null,
    onImagePaste = null,
    onSelectionChanged = null,
    onViewportChanged = null,
  }) {
    this.editorContainer = editorContainer;
    const fileList = getFileList ?? (() => []);
    this.suggestWikiLink = wikiLinkSuggestions(fileList);
    this.wikiLinkCompletionSource = wikiLinkCompletions(fileList);
    this.initialTheme = initialTheme;
    this.lineInfoElement = lineInfoElement;
    this.lineWrappingEnabled = lineWrappingEnabled;
    this.vimModeEnabled = Boolean(vimModeEnabled);
    this.onDocChanged = onDocChanged;
    this.onImagePaste = onImagePaste;
    this.onSelectionChanged = onSelectionChanged;
    this.onViewportChanged = onViewportChanged;
    this.editorView = null;
    this.undoManager = null;
    this.themeCompartment = new Compartment();
    this.syntaxThemeCompartment = new Compartment();
    this.lineWrappingCompartment = new Compartment();
    this.vimModeCompartment = new Compartment();
    this.pendingFrames = new Map();
    this.remoteUpdateFlashTimer = 0;
    this.lastLocalInputAt = 0;
    this.scheduleFrame = (purpose, callback) => {
      const pending = this.pendingFrames.get(purpose);
      if (pending !== undefined) cancelAnimationFrame(pending);
      this.pendingFrames.set(purpose, requestAnimationFrame(() => {
        this.pendingFrames.delete(purpose);
        callback();
      }));
    };
    this.handleScroll = () => {
      if (!this.pendingFrames.has('viewport')) this.scheduleFrame('viewport', () => this.emitViewportChange());
    };
    this.handleLocalInputActivity = () => {
      this.lastLocalInputAt = Date.now();
    };
  }

  createUpdateListener() {
    return EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        this.previewEdit?.sourceChanged(update);
        this.onDocChanged?.();
      }

      if (update.selectionSet || update.docChanged) {
        this.updateCursorInfo(update.state);
        this.onSelectionChanged?.(update.state);
      }
    });
  }

  getBaseExtensions(filePath, { readOnly = false } = {}) {
    const extensions = [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      foldGutter(),
      drawSelection(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      markdownSyntax,
      bracketMatching({ renderMatch: renderBracketMatch }),
      closeBrackets(),
      autocompletion(),
      EditorState.languageData.of(() => [{
        autocomplete: this.wikiLinkCompletionSource,
      }]),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      createSearchNavigationListener(this.scheduleFrame),
      this.vimModeCompartment.of([]),
      ...(!readOnly && isMarkdownFilePath(filePath) ? markdownCommands : []),
      keymap.of([
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...searchKeymap.map((binding) => (
          binding.run === openSearchPanel
            ? { ...binding, run: (view) => openSearchPanelPreservingViewport(view, this.scheduleFrame) }
            : binding
        )),
        ...foldKeymap,
        indentWithTab,
      ]),
      EditorView.contentAttributes.of({
        'aria-label': 'Markdown editor',
      }),
      createLanguageExtension(filePath),
      this.themeCompartment.of(createEditorTheme(this.initialTheme)),
      this.syntaxThemeCompartment.of(this.initialTheme === 'dark' ? oneDark : lightSyntaxTheme),
      this.lineWrappingCompartment.of(this.lineWrappingEnabled ? EditorView.lineWrapping : []),
      remoteUpdateFlashField,
      commentHighlightField,
      this.createUpdateListener(),
    ];

    if (readOnly) {
      extensions.push(EditorState.readOnly.of(true));
      extensions.push(EditorView.editable.of(false));
      return extensions;
    }

    extensions.push(Prec.highest(EditorView.domEventHandlers({
      paste: (event) => handleImagePasteEvent(event, this.onImagePaste),
    })));
    return extensions;
  }

  clearEditorDom({ preserveLoadingIndicator = true } = {}) {
    if (!this.editorContainer) {
      return;
    }

    const loadingIndicator = preserveLoadingIndicator
      ? this.editorContainer.querySelector('#editorLoading')
      : null;
    Array.from(this.editorContainer.children).forEach((child) => {
      if (child !== loadingIndicator) {
        child.remove();
      }
    });
  }

  cancelEditorTasks() {
    this.pendingFrames.forEach((id) => cancelAnimationFrame(id));
    this.pendingFrames.clear();
    clearTimeout(this.remoteUpdateFlashTimer);
    this.remoteUpdateFlashTimer = 0;
  }

  teardownEditorView({ clearContainer = false } = {}) {
    this.cancelEditorTasks();
    this.editorView?.contentDOM?.removeEventListener('beforeinput', this.handleLocalInputActivity);
    this.editorView?.contentDOM?.removeEventListener('keydown', this.handleLocalInputActivity);
    this.editorView?.contentDOM?.removeEventListener('paste', this.handleLocalInputActivity);
    this.editorView?.contentDOM?.removeEventListener('compositionstart', this.handleLocalInputActivity);
    this.editorView?.scrollDOM?.removeEventListener('scroll', this.handleScroll);
    this.editorView?.destroy();
    this.editorView = null;

    if (clearContainer && this.editorContainer) {
      this.editorContainer.innerHTML = '';
      delete this.editorContainer.dataset.editorMode;
    }
  }

  mountEditor(state, { editorMode = 'collaborative', preserveScrollTop = 0 } = {}) {
    if (this.editorView && this.editorContainer.dataset.editorMode === 'provisional' && editorMode === 'collaborative') {
      this.cancelEditorTasks();
      this.editorView.setState(state);
    } else {
      this.teardownEditorView();
      this.clearEditorDom({ preserveLoadingIndicator: true });
      this.editorView = new EditorView({ parent: this.editorContainer, state });
      this.editorView.scrollDOM.addEventListener('scroll', this.handleScroll, { passive: true });
      this.editorView.contentDOM.addEventListener('beforeinput', this.handleLocalInputActivity);
      this.editorView.contentDOM.addEventListener('keydown', this.handleLocalInputActivity);
      this.editorView.contentDOM.addEventListener('paste', this.handleLocalInputActivity);
      this.editorView.contentDOM.addEventListener('compositionstart', this.handleLocalInputActivity);
    }
    // Parse beyond the viewport so diagram syntax does not recolor during scrolling.
    // Let CodeMirror parse large files incrementally, including during provisional mounts.
    if (state.doc.length < LARGE_DOCUMENT_CHAR_THRESHOLD) {
      forceParsing(this.editorView, state.doc.length, 50);
    }

    this.editorContainer.dataset.editorMode = editorMode;
    this.updateCursorInfo(this.editorView.state);
    this.onSelectionChanged?.(this.editorView.state);
    this.emitViewportChange();

    if (this.vimModeEnabled && editorMode !== 'provisional') {
      void this.applyVimExtension();
    }

    if (preserveScrollTop > 0) {
      this.scheduleFrame('mount-scroll', () => {
        if (this.editorView?.scrollDOM) {
          this.editorView.scrollDOM.scrollTop = preserveScrollTop;
        }
      });
    }
  }

  initialize({ awareness, filePath, undoManager, ytext }) {
    const preserveScrollTop = this.editorView?.scrollDOM?.scrollTop ?? 0;
    this.undoManager = undoManager;
    const state = EditorState.create({
      doc: ytext.toString(),
      extensions: [
        ...this.getBaseExtensions(filePath),
        keymap.of(yUndoManagerKeymap),
        yCollab(ytext, awareness, { undoManager }),
      ],
    });

    this.mountEditor(state, {
      editorMode: 'collaborative',
      preserveScrollTop,
    });
  }

  initializeProvisional({ content = '', filePath }) {
    const preserveScrollTop = this.editorView?.scrollDOM?.scrollTop ?? 0;
    this.undoManager = null;
    const state = EditorState.create({
      doc: String(content ?? ''),
      extensions: this.getBaseExtensions(filePath, { readOnly: true }),
    });

    this.mountEditor(state, {
      editorMode: 'provisional',
      preserveScrollTop,
    });
  }

  destroy() {
    this.previewEdit?.finish(false);
    this.previewEditor?.destroy();
    this.previewEditor = null;
    this.previewHighlighting?.destroy();
    this.previewHighlighting = null;
    this.undoManager = null;
    this.teardownEditorView({ clearContainer: true });
  }

  getText() {
    return this.editorView?.state.doc.toString() ?? '';
  }

  getDoc() {
    return this.editorView?.state.doc ?? null;
  }

  getState() {
    return this.editorView?.state ?? null;
  }

  getScrollContainer() {
    return this.editorView?.scrollDOM ?? null;
  }

  applyTheme(theme) {
    if (!this.editorView) {
      return;
    }

    const syntaxTheme = theme === 'dark' ? oneDark : lightSyntaxTheme;
    this.editorView.dispatch({
      effects: [
        this.themeCompartment.reconfigure(createEditorTheme(theme)),
        this.syntaxThemeCompartment.reconfigure(syntaxTheme),
      ],
    });
    this.previewEdit?.applyTheme?.(syntaxTheme);
  }

  isLineWrappingEnabled() {
    return this.lineWrappingEnabled;
  }

  isVimModeEnabled() {
    return this.vimModeEnabled;
  }

  async applyVimExtension() {
    if (!this.vimModeEnabled || !this.editorView || this.editorView.state.readOnly) {
      return;
    }

    const { vim } = await import('@replit/codemirror-vim');
    if (!this.vimModeEnabled || !this.editorView || this.editorView.state.readOnly) {
      return;
    }

    this.editorView.dispatch({
      effects: this.vimModeCompartment.reconfigure(vim({ status: true })),
    });
  }

  setVimMode(enabled) {
    const nextEnabled = Boolean(enabled);
    if (nextEnabled === this.vimModeEnabled) {
      return nextEnabled;
    }

    this.vimModeEnabled = nextEnabled;
    if (!this.editorView || this.editorView.state.readOnly) {
      return nextEnabled;
    }

    if (!nextEnabled) {
      this.editorView.dispatch({
        effects: this.vimModeCompartment.reconfigure([]),
      });
      this.editorView.focus();
      return nextEnabled;
    }

    void this.applyVimExtension().then(() => {
      this.editorView?.focus();
    });
    return nextEnabled;
  }

  setLineWrapping(enabled) {
    this.lineWrappingEnabled = Boolean(enabled);

    if (!this.editorView) {
      return this.lineWrappingEnabled;
    }

    this.editorView.dispatch({
      effects: this.lineWrappingCompartment.reconfigure(
        this.lineWrappingEnabled ? EditorView.lineWrapping : [],
      ),
    });

    return this.lineWrappingEnabled;
  }

  requestMeasure() {
    this.editorView?.requestMeasure();
  }

  async formatDocument(filePath) {
    const view = this.editorView;
    if (!view || view.state.readOnly) {
      return 'unsupported';
    }

    const source = view.state.doc.toString();
    const formatted = await formatDocumentText(filePath, source);
    if (formatted == null) {
      return 'unsupported';
    }
    if (this.editorView !== view || view.state.doc.toString() !== source) {
      return 'changed';
    }
    if (formatted === source) {
      return 'unchanged';
    }

    const selection = EditorSelection.create(view.state.selection.ranges.map(({ anchor, head }) => (
      EditorSelection.range(Math.min(anchor, formatted.length), Math.min(head, formatted.length))
    )));
    view.dispatch({
      changes: { from: 0, to: source.length, insert: formatted },
      selection,
      scrollIntoView: true,
      userEvent: 'input.format',
    });
    view.focus();
    return 'formatted';
  }

  runEditorCommand(commandId) {
    if (!this.editorView) {
      return false;
    }

    const normalizedCommandId = String(commandId ?? '');
    if ((normalizedCommandId === 'undo' || normalizedCommandId === 'redo') && this.undoManager) {
      if (this.previewEdit) return this.previewEdit.history(normalizedCommandId === 'redo');
      const applied = this.undoManager[normalizedCommandId]() != null;
      if (applied) {
        this.editorView.focus();
      }
      return applied;
    }

    const command = EDITOR_COMMANDS[normalizedCommandId];
    if (typeof command !== 'function') {
      return false;
    }

    if (this.previewEdit && (normalizedCommandId === 'indentMore' || normalizedCommandId === 'indentLess')) {
      return this.previewEdit.indent(normalizedCommandId === 'indentMore');
    }
    const applied = command(this.editorView, this.scheduleFrame);
    if (applied && normalizedCommandId !== 'openSearch') {
      this.editorView.focus();
    }

    return applied;
  }

  flashRemoteRange({ from = 0, to = 0 } = {}, durationMs = REMOTE_UPDATE_FLASH_DURATION_MS) {
    const state = this.editorView?.state;
    if (!state || state.doc.length === 0) {
      return false;
    }

    let start = Math.min(Math.max(Math.round(from), 0), state.doc.length);
    let end = Math.min(Math.max(Math.round(to), 0), state.doc.length);
    if (end <= start) {
      if (start < state.doc.length) {
        end = start + 1;
      } else if (start > 0) {
        start -= 1;
        end = start + 1;
      } else {
        return false;
      }
    }

    const rangeLength = Math.max(end - start, 0);
    const showCaret = (
      rangeLength <= REMOTE_UPDATE_CARET_MAX_LENGTH
      && (Date.now() - this.lastLocalInputAt) > RECENT_LOCAL_INPUT_WINDOW_MS
    );

    this.editorView.dispatch({
      effects: addRemoteUpdateFlashEffect.of({ from: start, showCaret, to: end }),
    });

    if (this.remoteUpdateFlashTimer) {
      clearTimeout(this.remoteUpdateFlashTimer);
    }

    this.remoteUpdateFlashTimer = window.setTimeout(() => {
      this.remoteUpdateFlashTimer = 0;
      this.editorView?.dispatch({
        effects: clearRemoteUpdateFlashEffect.of(null),
      });
    }, durationMs);

    return true;
  }

  getViewportState(viewportRatio = 0.35) {
    return {
      topLine: this.getTopVisibleLineNumber(viewportRatio),
      viewportRatio,
    };
  }

  getTopVisibleLineNumber(viewportRatio = 0) {
    if (!this.editorView) {
      return 1;
    }

    const scrollerRect = this.editorView.scrollDOM.getBoundingClientRect();
    const viewportOffset = Math.max(scrollerRect.height * viewportRatio, 8);
    const visibleBlock = this.editorView.lineBlockAtHeight(
      (scrollerRect.top + viewportOffset) - this.editorView.documentTop,
    );

    if (!visibleBlock) {
      return 1;
    }

    return this.editorView.state.doc.lineAt(visibleBlock.from).number;
  }

  getCurrentSelectionLineRange() {
    const state = this.editorView?.state;
    if (!state) {
      return null;
    }

    const { doc, selection } = state;
    const { from, to } = getSelectionBounds(selection);
    const startLine = doc.lineAt(from).number;
    let safeTo = Math.min(Math.max(to, from), doc.length);
    if (safeTo > from && doc.lineAt(safeTo).from === safeTo) {
      safeTo -= 1;
    }

    return {
      endLine: doc.lineAt(safeTo).number,
      startLine,
    };
  }

  getCurrentSelectionCommentAnchor() {
    const state = this.editorView?.state;
    if (!state) {
      return null;
    }

    const { doc, selection } = state;
    const { from, to } = getSelectionBounds(selection);
    const isCollapsed = from === to;

    if (isCollapsed) {
      const line = doc.lineAt(from);
      return {
        anchorKind: 'line',
        anchorQuote: normalizeCommentQuote(line.text),
        endIndex: line.to,
        endLine: line.number,
        startIndex: line.from,
        startLine: line.number,
      };
    }

    let safeTo = Math.min(Math.max(to, from), doc.length);
    if (safeTo > from && doc.lineAt(safeTo).from === safeTo) {
      safeTo -= 1;
    }

    return {
      anchorKind: 'text',
      anchorQuote: normalizeCommentQuote(doc.sliceString(from, to)),
      endIndex: to,
      endLine: doc.lineAt(safeTo).number,
      startIndex: from,
      startLine: doc.lineAt(from).number,
    };
  }

  getAnchorClientRect(anchor) {
    const state = this.editorView?.state;
    const editorView = this.editorView;
    if (!state || !editorView || !anchor) {
      return null;
    }

    const kind = anchor.anchorKind || anchor.kind || 'line';
    const startIndex = Math.min(Math.max(Math.round(anchor.startIndex ?? 0), 0), state.doc.length);
    const endIndex = Math.min(Math.max(Math.round(anchor.endIndex ?? startIndex), startIndex), state.doc.length);

    if (kind === 'text' && endIndex > startIndex) {
      const startCoords = editorView.coordsAtPos(startIndex);
      const endCoords = editorView.coordsAtPos(Math.max(endIndex - 1, startIndex));
      if (startCoords && endCoords) {
        return {
          bottom: Math.max(startCoords.bottom, endCoords.bottom),
          height: Math.max(startCoords.bottom, endCoords.bottom) - Math.min(startCoords.top, endCoords.top),
          left: Math.min(startCoords.left, endCoords.left),
          right: Math.max(startCoords.right, endCoords.right),
          top: Math.min(startCoords.top, endCoords.top),
          width: Math.max(startCoords.right, endCoords.right) - Math.min(startCoords.left, endCoords.left),
        };
      }
    }

    const targetLine = state.doc.line(
      Math.min(Math.max(Math.round(anchor.startLine ?? 1), 1), state.doc.lines),
    );
    return getEditorLineClientRect(editorView, targetLine.from);
  }

  /**
   * Draws one CodeMirror mark decoration per commented anchor (optionally
   * tinted with the thread creator's color). Anchors use the same shapes as
   * getAnchorClientRect: text anchors carry document positions, line anchors
   * highlight their whole line.
   */
  setCommentHighlights(entries = []) {
    const editorView = this.editorView;
    const state = editorView?.state;
    if (!editorView || !state) {
      return;
    }

    const value = [];
    for (const { anchor, color } of entries) {
      if (!anchor) {
        continue;
      }
      const kind = anchor.anchorKind || anchor.kind || 'line';
      let from = null;
      let to = null;
      if (kind === 'text') {
        from = Math.min(Math.max(Math.round(anchor.startIndex ?? 0), 0), state.doc.length);
        to = Math.min(Math.max(Math.round(anchor.endIndex ?? from), from), state.doc.length);
      }
      if (from === null || to === null || to <= from) {
        const line = state.doc.line(
          Math.min(Math.max(Math.round(anchor.startLine ?? 1), 1), state.doc.lines),
        );
        from = line.from;
        to = line.to;
      }
      if (to > from) {
        value.push({ color, from, to });
      }
    }

    editorView.dispatch({ effects: commentHighlightDecorateEffect.of(value) });
  }

  getSelectionChipClientRect(anchor) {
    const state = this.editorView?.state;
    const editorView = this.editorView;
    if (!state || !editorView || !anchor) {
      return null;
    }

    const startIndex = Math.min(Math.max(Math.round(anchor.startIndex ?? 0), 0), state.doc.length);
    const startLine = state.doc.lineAt(startIndex);
    return getEditorLineClientRect(editorView, startLine.from);
  }

  scrollToLine(lineNumber, viewportRatio = 0) {
    const state = this.editorView?.state;
    const scroller = this.editorView?.scrollDOM;
    if (!state || !scroller || !this.editorView) {
      return false;
    }

    const targetLineNumber = Math.min(
      Math.max(Math.round(lineNumber), 1),
      state.doc.lines,
    );
    const line = state.doc.line(targetLineNumber);
    const lineBlock = this.editorView.lineBlockAt(line.from);
    const maxScrollTop = Math.max(scroller.scrollHeight - scroller.clientHeight, 0);
    const viewportOffset = viewportRatio > 0 ? scroller.clientHeight * viewportRatio : 8;
    const nextScrollTop = Math.min(
      Math.max(lineBlock.top - viewportOffset, 0),
      maxScrollTop,
    );

    scroller.scrollTo({ top: nextScrollTop });
    if (viewportRatio === 0 && scroller.clientHeight > viewportOffset) {
      // Keep the immediate jump, then correct estimated heights as CodeMirror measures distant lines.
      this.editorView.dispatch({
        effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin: viewportOffset }),
      });
    }
    return true;
  }

  revealSearchMatch({ column = 1, length = 0, line = 1 } = {}) {
    const state = this.editorView?.state;
    if (!state || !this.editorView) {
      return false;
    }

    const targetLineNumber = Math.min(
      Math.max(Math.round(Number(line) || 1), 1),
      state.doc.lines,
    );
    const targetLine = state.doc.line(targetLineNumber);
    const columnOffset = Math.min(
      Math.max(Math.round(Number(column) || 1) - 1, 0),
      targetLine.length,
    );
    const from = targetLine.from + columnOffset;
    const to = Math.min(
      from + Math.max(Math.round(Number(length) || 0), 0),
      targetLine.to,
    );

    this.editorView.dispatch({
      scrollIntoView: true,
      selection: EditorSelection.range(from, Math.max(to, from)),
    });
    this.editorView.focus();
    this.scrollToLine(targetLineNumber, 0.2);
    return true;
  }

  scrollToPosition(position, alignment = 'center') {
    const state = this.editorView?.state;
    const scroller = this.editorView?.scrollDOM;
    if (!state || !scroller || !this.editorView) {
      return false;
    }

    const targetPosition = Math.min(Math.max(Math.round(position), 0), state.doc.length);
    const lineBlock = this.editorView.lineBlockAt(targetPosition);
    const maxScrollTop = Math.max(scroller.scrollHeight - scroller.clientHeight, 0);
    let nextScrollTop = lineBlock.top;

    if (alignment === 'center') {
      nextScrollTop = lineBlock.top - ((scroller.clientHeight - lineBlock.height) / 2);
    }

    scroller.scrollTo({
      top: Math.min(Math.max(nextScrollTop, 0), maxScrollTop),
    });

    return true;
  }

  getSelectionFormatting(origin) {
    if (!this.editorView || this.editorView.state.readOnly) return null;
    if (origin === 'editor') {
      return this.editorView.hasFocus && !this.previewEdit ? selectionMarks(this.editorView.state) : null;
    }
    return this.previewEdit?.selectionMarks?.() ?? null;
  }

  applyMarkdownToolbarAction(action) {
    return this.previewEdit ? this.previewEdit.format(action) : applyMarkdownAction(this.editorView, action);
  }

  mountPreview(host, renderEmbed) {
    if (!host) return;
    // Theme changes also queue a preview commit. Apply its code colors once,
    // alongside the new DOM, using the current collaborative editor state.
    this.previewHighlighting ??= new PreviewCodeHighlighting();
    this.previewHighlighting.refresh(host, this.editorView.state.facet(EditorView.darkTheme) ? 'dark' : 'light');
    if (this.previewEditor?.host === host) {
      this.previewEditor.projection = null;
      return;
    }
    this.previewEditor?.destroy();
    this.previewEditor = new PreviewEditor(host, renderEmbed);
  }

  editPreview(host, block, event, onFinish) {
    const source = this.editorView;
    if (!source || source.state.readOnly || this.previewEdit) return;
    closeCompletion(source);
    const editor = block.matches('pre') || event.target.closest('[data-preview-source-action]') ? PreviewSourceEditor : this.previewEditor;
    const options = {
      syntaxTheme: source.state.facet(EditorView.darkTheme) ? oneDark : lightSyntaxTheme,
      host, block, event, source, undoManager: this.undoManager,
      suggestWikiLink: this.suggestWikiLink, wikiLinkCompletionSource: this.wikiLinkCompletionSource,
      onFinish: (changed, fenceLine) => {
        this.previewEdit = null;
        if (changed) return onFinish(fenceLine);
        if (block.matches('pre')) this.previewHighlighting?.observe(block.querySelector(':scope > code'));
      },
    };
    this.previewEdit = editor?.open(options);
    // A renderer plugin may produce markup that cannot be projected to
    // rich text. Only fall back for a single, unambiguous source block.
    if (!this.previewEdit && window.getSelection().isCollapsed) {
      const container = block.closest('[data-preview-render-host] > *');
      const mapped = container?.matches('.table-wrapper') ? block.closest('table') : container;
      if (mapped?.dataset.sourceLine) this.previewEdit = PreviewSourceEditor.open({ ...options, block: mapped });
    }
  }

  getPreviewCode(element) {
    if (this.previewEdit?.code === element) return this.previewEdit.view.state.doc.toString();
    return element.textContent;
  }

  finishPreviewEdit() {
    return this.previewEdit?.finish();
  }

  isEditingPreview() {
    return Boolean(this.previewEdit);
  }

  insertText(text) {
    if (!this.editorView) {
      return false;
    }

    const insertValue = String(text ?? '');
    const { state } = this.editorView;
    const range = state.selection.main;
    const anchor = range.from + insertValue.length;

    this.editorView.dispatch({
      changes: {
        from: range.from,
        insert: insertValue,
        to: range.to,
      },
      scrollIntoView: true,
      selection: {
        anchor,
        head: anchor,
      },
      userEvent: 'input',
    });
    this.editorView.focus();
    return true;
  }

  applyTextReplacements(replacements) {
    if (!this.editorView) {
      throw new Error('The editor is not available');
    }

    const { state } = this.editorView;
    const changes = resolveExactTextChanges(state.doc.toString(), replacements);

    this.editorView.dispatch({ changes, userEvent: 'input' });
    return changes.length;
  }

  replaceText(text) {
    if (!this.editorView) {
      return false;
    }

    const nextText = String(text ?? '');
    const { state } = this.editorView;
    this.editorView.dispatch({
      changes: {
        from: 0,
        insert: nextText,
        to: state.doc.length,
      },
      selection: {
        anchor: 0,
        head: 0,
      },
      userEvent: 'input',
    });
    this.editorView.focus();
    return true;
  }

  toggleTaskListItem(lineNumber) {
    const state = this.editorView?.state;
    if (!this.editorView || !state) {
      return false;
    }

    const targetLineNumber = Number.parseInt(String(lineNumber ?? ''), 10);
    if (!Number.isFinite(targetLineNumber)) {
      return false;
    }

    const safeLineNumber = Math.min(Math.max(targetLineNumber, 1), state.doc.lines);
    const line = state.doc.line(safeLineNumber);
    const markerMatch = TASK_LIST_MARKER_PATTERN.exec(line.text);
    if (!markerMatch) {
      return false;
    }

    const [, prefix, marker] = markerMatch;
    const markerFrom = line.from + prefix.length;
    const nextMarker = marker === ' ' ? 'x' : ' ';

    this.editorView.dispatch({
      changes: {
        from: markerFrom,
        insert: nextMarker,
        to: markerFrom + 1,
      },
      userEvent: 'input',
    });
    return true;
  }

  updateCursorInfo(state) {
    if (!this.lineInfoElement) {
      return;
    }

    const position = state.selection.main.head;
    const line = state.doc.lineAt(position);
    const column = position - line.from + 1;
    // Replacing the header's children invalidates :has() rules across both panes.
    const label = `Ln ${line.number}, Col ${column}`;
    const text = this.lineInfoElement.firstChild;
    if (text?.nodeType === Node.TEXT_NODE) text.data = label;
    else this.lineInfoElement.textContent = label;
  }

  emitViewportChange() {
    this.onViewportChanged?.(this.getViewportState());
  }
}

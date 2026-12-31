import { Editor } from '@tiptap/core';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';

import { applyMarkdownAction, shortcuts, slashCommands } from './markdown-commands.js';
import { preparePreview, previewExtensions, readPreview, readPreviewRange, readSelection, toggleTask } from './preview-edit-surface.js';
import { PreviewMarkdownBridge } from './preview-markdown-bridge.js';
import { EditorSuggestionMenu } from './editor-suggestion-menu.js';
import { moveCell } from './preview-table.js';

const marks = { bold: 'toggleBold', italic: 'toggleItalic', code: 'toggleCode', strikethrough: 'toggleStrike' };

function inCell(state) {
  return state.selection.$head.parent.type.name === 'previewCell';
}

function blockCommand(chain, action) {
  if (action === 'paragraph') return chain.clearNodes().run();
  if (action === 'quote') return chain.toggleNode('quote', 'paragraph').run();
  if (action === 'task-list') return chain.toggleBulletList().updateAttributes('listItem', { task: ' ' }).run();
  if (action === 'bullet-list') return chain.toggleBulletList().run();
  if (action === 'numbered-list') return chain.toggleOrderedList().run();
  if (/^heading-[1-6]$/u.test(action)) return chain.toggleHeading({ level: Number(action.at(-1)) }).run();
  return false;
}

export class PreviewEditor {
  constructor(host, renderEmbed) {
    this.closed = true;
    this.host = host;
    this.renderEmbed = renderEmbed;
    this.editor = new Editor({
      element: (dom) => host.before(dom),
      injectCSS: false,
      enableCoreExtensions: { tabindex: false },
      extensions: [
        StarterKit.configure({
          // The source session owns history. Unsupported structures stay in
          // their original node views and cannot be introduced through paste.
          undoRedo: false, trailingNode: false, link: false, underline: false,
          horizontalRule: false, blockquote: false, codeBlock: false, gapcursor: false,
        }),
        ...previewExtensions(this),
      ],
      content: { type: 'doc', content: [{ type: 'previewDisplay' }] },
      editorProps: {
        scrollThreshold: 10,
        scrollMargin: 20,
        editable: (state) => state.doc.firstChild.type.name !== 'previewDisplay',
        attributes: (state) => state.doc.firstChild.type.name === 'previewDisplay'
          ? { role: 'presentation' }
          : { role: 'textbox', tabindex: '0', 'aria-label': inCell(state) ? 'Edit table' : 'Edit preview text', 'aria-multiline': 'true' },
        handlePaste: (view, event) => {
          if (!inCell(view.state)) return false;
          const text = event.clipboardData?.getData('text/plain');
          if (!text) return false;
          view.dispatch(view.state.tr.insertText(text.replace(/\r?\n/gu, ' ')));
          return true;
        },
        handleKeyDown: (_view, event) => this.keydown(event),
      },
      onTransaction: ({ transaction }) => this.transaction(transaction),
      onBlur: () => queueMicrotask(() => {
        if (!this.closed && !this.editor.view.hasFocus()) this.finish();
      }),
    });
    const { view, state } = this.editor;
    this.commands = new EditorSuggestionMenu(view.dom, 'previewCommands', () => view.coordsAtPos(this.menuAnchor));
    this.displayState = state;
  }

  resetProjection(doc) {
    this.stopPreparing?.();
    this.projection = null;
    const { host } = this;
    if (!window.requestIdleCallback || host.childElementCount < 128) return;

    // Start only on pointer movement over an editable preview. Avoid caching
    // tables whose live column widths can change without a source edit.
    let idle;
    let work;
    const prepare = (deadline) => {
      const start = performance.now();
      while (!deadline || (deadline.timeRemaining() > 2 && performance.now() - start < 5)) {
        const step = work.next();
        if (step.done) {
          this.projection = step.value;
          this.stopPreparing = null;
          return;
        }
      }
      idle = requestIdleCallback(prepare);
    };
    const start = (event) => {
      if (event.pointerType === 'touch' || !host.querySelector('.preview-editable') || host.querySelector('table')) return;
      work = preparePreview([...host.children], doc, this.editor.schema);
      idle = requestIdleCallback(prepare);
    };
    host.addEventListener('pointermove', start, { once: true });
    this.stopPreparing = (source) => {
      host.removeEventListener('pointermove', start);
      if (idle != null) cancelIdleCallback(idle);
      this.stopPreparing = null;
      // A click before the last idle slice can finish the same projection.
      if (work && source === doc) prepare();
    };
  }

  projectSelection(source, block, event) {
    const preview = event.range
      ? readPreviewRange(this.host, source, this.editor.schema, event.range)
      : readPreview(this.host, source, this.editor.schema, this.projection);
    if (!preview) return null;
    const endpoints = readSelection(preview.rows, block, event);
    if (!endpoints) return null;
    const bridge = new PreviewMarkdownBridge(preview.doc, source, preview.rows);
    const position = ({ row, index }) => bridge.rows[preview.rows.indexOf(row)].pos + index;
    const selection = TextSelection.create(preview.doc, position(endpoints.anchor), position(endpoints.head));
    return { preview, bridge, selection };
  }

  // Only the renderer and the source session can supply a new projection.
  // Installing it directly avoids dispatching a synthetic edit to Yjs.
  open({ source, block, event, undoManager, onFinish, suggestWikiLink }) {
    this.stopPreparing?.(source.state.doc);
    const { view } = this.editor;
    const projected = this.projectSelection(source.state.doc, block, event);
    if (!projected) return null;
    this.suggestWikiLink = suggestWikiLink;
    this.source = source;
    this.undoManager = undoManager;
    this.historyViews = new WeakMap();
    this.onFinish = onFinish;
    this.changed = false;
    this.original = [...this.host.childNodes];
    const { preview, bridge, selection } = projected;
    this.projection = preview;
    this.bridge = bridge;
    const { doc } = preview;
    undoManager?.stopCapturing();
    view.updateState(EditorState.create({ doc, selection, plugins: this.displayState.plugins }));
    this.closed = false;
    this.transaction(view.state.tr.setSelection(selection));
    view.focus();
    return this;
  }

  transaction(tr) {
    if (!this.bridge || this.receiving || this.closed || (!tr.docChanged && !tr.selectionSet)) return;
    const state = this.editor.state;
    const before = tr.docChanged && this.snapshot(tr.before);
    const changes = tr.docChanged ? this.bridge.update(state.doc, tr) : [];
    if (!changes) {
      this.finish();
      return;
    }
    const selection = this.bridge.selection(state.selection);
    const previous = this.source.state.selection.main;
    if (!changes.length) {
      if (!selection || (selection.head === previous.head && selection.anchor === previous.anchor)) return;
      this.undoManager?.stopCapturing();
      this.commands.close();
    }
    if (tr.getMeta('taskToggle') || tr.steps.some((step) => step.structure) || changes.some((change) => change.insert.includes('\n') || this.source.state.sliceDoc(change.from, change.to).includes('\n'))) {
      this.undoManager?.stopCapturing();
    }
    this.writing = true;
    try {
      this.source.dispatch({ changes, selection: selection ?? undefined, userEvent: changes.length ? 'input.preview' : 'select' });
    } finally {
      this.writing = false;
    }
    if (changes.length) {
      const item = this.undoManager?.undoStack.at(-1);
      if (item && !this.historyViews.has(item)) this.historyViews.set(item, before);
      if (tr.getMeta('taskToggle')) this.undoManager?.stopCapturing();
      else this.showCommands();
    }
  }

  snapshot(doc) {
    return { doc, rows: this.bridge.rows, source: this.source.state.doc };
  }

  sourceChanged(update) {
    this.changed = true;
    if (this.writing) return;
    this.commands.close();
    this.receiving = true;
    try {
      const { view } = this.editor;
      // Yjs owns undo. Reuse the exact ProseMirror structure only when
      // the source it restored still matches, including any remote edits.
      if (this.replay?.source.eq(update.state.doc)) {
        this.bridge.rows = this.replay.rows;
        const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, this.replay.doc.content);
        view.dispatch(this.bridge.restore(tr, update.state.selection.main));
      } else {
        this.historyViews = new WeakMap();
        if (!this.bridge.receive(view, update)) this.finish(false);
      }
    } finally {
      this.receiving = false;
    }
  }

  indent(increase) {
    if (!this.bridge.selection(this.editor.state.selection)) return false;
    const { commands } = this.editor;
    return increase ? commands.sinkListItem('listItem') : commands.liftListItem('listItem');
  }

  selectionMarks() {
    const { selection } = this.editor.state;
    if (selection.empty || !this.bridge?.selection(selection)) return null;
    return Object.keys(marks).filter((action) => this.editor.isActive(action === 'strikethrough' ? 'strike' : action));
  }

  format(action) {
    if (!this.bridge.selection(this.editor.state.selection)) return false;
    this.undoManager?.stopCapturing();
    const command = marks[action];
    if (command) return this.editor.commands[command]();
    if (inCell(this.editor.state)) return false;
    if (blockCommand(this.editor.chain(), action)) return true;
    this.finish();
    return applyMarkdownAction(this.source, action);
  }

  history(redo) {
    this.commands.close();
    if (!this.undoManager) return false;
    const before = this.snapshot(this.editor.state.doc);
    const { undoStack, redoStack } = this.undoManager;
    this.replay = this.historyViews.get((redo ? redoStack : undoStack).at(-1));
    const applied = this.undoManager[redo ? 'redo' : 'undo']() != null;
    this.replay = null;
    if (applied && !this.closed) {
      const item = (redo ? undoStack : redoStack).at(-1);
      if (item) this.historyViews.set(item, before);
      const { view } = this.editor;
      view.dispatch(this.bridge.restore(view.state.tr, this.source.state.selection.main));
    }
    return applied;
  }

  enter(mod) {
    const { commands, state, view } = this.editor;
    const { $head } = state.selection;
    if (mod) return $head.depth > 1 && toggleTask(view, $head.before(-1));
    if ($head.depth === 1) return commands.splitBlock({ keepMarks: false });
    // An empty task uses the normal list exit / outdent handling.
    if ($head.node(-1).attrs.task != null && $head.parent.content.size) {
      return commands.splitListItem('listItem', { task: ' ' });
    }
    return false;
  }

  keydown(event) {
    if (event.isComposing) return false;
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    const action = mod && shortcuts['Mod-' + (event.shiftKey ? 'Shift-' : '') + key];
    const { view, state } = this.editor;
    if (this.commands.keydown(event)) return true;
    if (inCell(state) && (key === 'tab' || key === 'enter')) {
      return moveCell(view, this.bridge.rows, event);
    }
    if (action) this.format(action);
    else if (mod && (key === 'z' || key === 'y')) this.history(event.shiftKey || key === 'y');
    else if (mod && key === 'a') {
      const { $head, from, to } = state.selection;
      if (from === $head.start() && to === $head.end()) return inCell(state);
      view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, $head.start(), $head.end())));
    } else if (!mod && (key === 'home' || key === 'end')) {
      const { $head, anchor } = state.selection;
      const pos = key === 'home' ? $head.start() : $head.end();
      view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, event.shiftKey ? anchor : pos, pos)).scrollIntoView());
    } else if (key === 'enter' && !event.shiftKey) {
      return this.enter(mod);
    } else if (key === 'escape') this.finish();
    else return false;
    return true;
  }

  showWikiLinks($head, before, result) {
    const { view } = this.editor;
    // Replace the opening brackets too. The entire link is one inline token.
    const opening = result.embed ? '![[' : '[[';
    const from = $head.pos - before.text.length + result.from - opening.length;
    const to = $head.pos + ($head.nodeAfter?.text?.startsWith(']]') ? 2 : 0);
    this.menuAnchor = from;
    const options = result.options.map(({ label, displayLabel, detail }) => ({
      label: displayLabel, description: detail || 'Vault root', icon: result.embed ? 'flow' : 'link', path: label,
    }));
    this.commands.show({ options }, ({ path }) => {
      this.undoManager?.stopCapturing();
      const token = view.state.schema.nodes.previewToken.create({ raw: opening + path + ']]', label: path }, null, before.marks);
      const tr = view.state.tr.replaceWith(from, to, token);
      view.dispatch(tr.setSelection(TextSelection.create(tr.doc, from + 1)).scrollIntoView());
      this.undoManager?.stopCapturing();
    }, result.embed ? 'Embed file' : 'Link to note');
  }

  showCommands() {
    const { view } = this.editor;
    const { $head, empty } = view.state.selection;
    if (!view.hasFocus() || !empty) return this.commands.close();
    const before = $head.nodeBefore;
    if (before?.isText && !before.marks.some((mark) => mark.type.name === 'code')) {
      const links = this.suggestWikiLink(before.text);
      if (links) return this.showWikiLinks($head, before, links);
    }
    if (inCell(view.state)) return this.commands.close();
    const { state } = this.source;
    const pos = state.selection.main.head;
    const result = slashCommands({ state, pos, preview: true });
    if (!result) return this.commands.close();
    this.menuAnchor = $head.start();
    this.commands.show(result, (item) => {
      if (item.action === 'wiki-link' || item.action === 'embed') {
        const opening = item.action === 'embed' ? '![[' : '[[';
        view.dispatch(view.state.tr.insertText(opening, $head.start(), $head.end()));
        return;
      }
      if (item.action) {
        const chain = this.editor.chain().deleteRange({ from: $head.start(), to: $head.end() });
        if ($head.depth > 1) chain.clearNodes();
        blockCommand(chain, item.action);
        return;
      }
      // Fences belong to the renderer. Don't project the snippet back into
      // the current paragraph as literal Markdown while switching views.
      const line = state.doc.lineAt(result.start).number;
      this.undoManager?.stopCapturing();
      this.writing = true;
      try {
        item.insert(this.source, item, result.start, pos);
      } finally {
        this.writing = false;
      }
      this.finish(true, line);
    });
  }

  destroy() {
    this.stopPreparing?.();
    this.finish(false);
    const { host } = this;
    this.editor.view.dom.before(host);
    host.removeAttribute('contenteditable');
    this.editor.destroy();
  }

  finish(refresh = true, fenceLine) {
    if (this.closed) return;
    this.closed = true;
    this.commands.close();
    this.undoManager?.stopCapturing();
    const { view } = this.editor;
    if (view.hasFocus()) view.dom.blur();
    // A document with only a display NodeView has an AllSelection. Don't
    // let ProseMirror expand the outgoing text selection to the entire page.
    const selection = window.getSelection();
    if (view.dom.contains(selection.anchorNode)) selection.removeAllRanges();
    view.updateState(this.displayState);
    for (const element of this.projection.elements) element.removeAttribute('contenteditable');
    if (this.projection.elements.length) this.host.replaceChildren(...this.original);
    this.original = this.bridge = this.historyViews = null;
    if (this.changed) this.projection = null;
    return this.onFinish(refresh && this.changed, fenceLine);
  }
}

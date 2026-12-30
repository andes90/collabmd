import { acceptCompletion, autocompletion, completionKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, indentLess, indentMore, indentWithTab } from '@codemirror/commands';
import { bracketMatching } from '@codemirror/language';
import { Compartment, EditorSelection } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';

import { codeLanguage } from '../domain/code-languages.js';
import { sourceEdits, sourceRegion } from '../domain/preview-source.js';

function codeSelection(element, length) {
  const selection = window.getSelection();
  if (selection.isCollapsed || !element.contains(selection.anchorNode) || !element.contains(selection.focusNode)) return null;
  function offset(node, position) {
    const range = document.createRange();
    range.setStart(element, 0);
    range.setEnd(node, position);
    return Math.min(length, range.toString().length);
  }
  return EditorSelection.range(offset(selection.anchorNode, selection.anchorOffset), offset(selection.focusNode, selection.focusOffset));
}

function createPanel(block, label, finish) {
  const panel = document.createElement('section');
  panel.className = 'preview-source-panel';
  const header = document.createElement('div');
  header.textContent = label;
  const done = document.createElement('button');
  done.type = 'button';
  done.className = 'ui-button ui-button--secondary ui-button--compact';
  done.textContent = 'Done';
  done.addEventListener('mousedown', (event) => event.preventDefault());
  done.addEventListener('click', finish);
  header.append(done);
  panel.append(header);
  (block.closest('.table-wrapper') ?? block).before(panel);
  return panel;
}

export class PreviewSourceEditor {
  static open(options) {
    const { block, source } = options;
    const { doc } = source.state;
    // Standalone diagrams only have a fence in the synthetic preview document.
    if (block.closest('.is-mermaid-file-preview, .is-plantuml-file-preview')) {
      const region = sourceRegion(doc, 0, doc.length, false);
      region.language = block.matches('.mermaid-shell') ? 'mermaid' : 'plantuml';
      return new PreviewSourceEditor(options, region);
    }
    const first = Number(block.dataset.sourceLine);
    const last = Number(block.dataset.sourceLineEnd);
    if (!first || !last || last < first || last > doc.lines) return null;
    const start = doc.line(first).from;
    const end = doc.line(last).to;
    const fenced = block.matches('pre, .mermaid-shell, .plantuml-shell');
    const region = sourceRegion(doc, start, end, fenced) ?? sourceRegion(doc, start, end, false);
    return new PreviewSourceEditor(options, region);
  }

  constructor({ block, event, source, onFinish, undoManager, syntaxTheme, wikiLinkCompletionSource }, region) {
    this.region = region;
    this.source = source;
    this.undoManager = undoManager;
    this.onFinish = onFinish;
    const code = region.open && block.matches('pre') && block.querySelector(':scope > code');
    const selection = event.type === 'snippet' ? EditorSelection.range(0, region.text.length)
      : code && codeSelection(code, region.text.length);
    const label = event.target.closest('[data-preview-source-action]')?.title ?? (code ? 'Edit code' : 'Edit Markdown');
    if (code) {
      this.code = code;
      this.original = [...code.childNodes];
      code.replaceChildren();
    } else {
      this.panel = createPanel(block, label, () => this.finish());
    }
    const wikiLinks = !code && !region.open && region.language === 'markdown';
    undoManager?.stopCapturing();
    this.theme = new Compartment();
    this.language = new Compartment();
    this.view = new EditorView({
      parent: code || this.panel,
      doc: region.text,
      extensions: [
        this.theme.of(syntaxTheme), this.language.of([]), bracketMatching(),
        wikiLinks ? autocompletion({ override: [wikiLinkCompletionSource], defaultKeymap: false }) : [],
        EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'false' }),
        keymap.of([
          { key: 'Mod-Enter', run: () => { this.finish(); return true; } },
          { key: 'Escape', run: (view) => {
            // CodeMirror keeps the listbox open but disables its options while refreshing.
            if (view.contentDOM.getAttribute('aria-haspopup') === 'listbox') return false;
            this.finish();
            return true;
          } },
          ...(wikiLinks ? [...completionKeymap, { key: 'Tab', run: acceptCompletion }] : []),
          { key: 'Mod-z', run: () => this.history(false) },
          { key: 'Mod-Shift-z', run: () => this.history(true) },
          { key: 'Mod-y', run: () => this.history(true) },
          indentWithTab, ...defaultKeymap,
        ]),
        EditorView.updateListener.of((update) => this.sync(update)),
        EditorView.domEventHandlers({ blur: () => queueMicrotask(() => {
          if (!this.closed && !this.view.hasFocus) this.finish();
        }) }),
      ],
    });
    this.setLanguage(region.language);
    this.view.focus();
    const pos = code && event.type === 'click' ? this.view.posAtCoords({ x: event.clientX, y: event.clientY }, false) : 0;
    this.view.dispatch({ selection: selection || EditorSelection.cursor(pos ?? 0) });
  }

  applyTheme(theme) {
    this.view.dispatch({ effects: this.theme.reconfigure(theme) });
  }

  setLanguage(name) {
    const description = codeLanguage(name);
    this.description = description;
    this.view.dispatch({ effects: this.language.reconfigure(description?.support ?? []) });
    if (!description || description.support) return;
    description.load().then((support) => {
      if (!this.closed && description === this.description) this.view.dispatch({ effects: this.language.reconfigure(support) });
    }).catch(() => { /* Keep the text editable if the grammar chunk is unavailable. */ });
  }

  sync(update) {
    if (this.receiving || this.closed || (!update.docChanged && !update.selectionSet)) return;
    const { changes, from } = sourceEdits(this.region, update.state.doc.toString());
    const { anchor, head } = update.state.selection.main;
    if (!update.docChanged) this.undoManager?.stopCapturing();
    this.writing = true;
    try {
      this.source.dispatch({ changes, selection: { anchor: from + anchor, head: from + head },
        userEvent: changes.length ? 'input.preview' : 'select' });
    } finally {
      this.writing = false;
    }
  }

  sourceChanged({ changes, state }) {
    this.changed = true;
    const start = changes.mapPos(this.region.start, -1);
    const end = changes.mapPos(this.region.end, 1);
    const previous = this.region;
    this.region = sourceRegion(state.doc, start, end, Boolean(previous.open));
    if (!this.region) return this.finish(false);
    if (previous.open && this.region.language !== previous.language) this.setLanguage(this.region.language);
    if (!this.writing) this.restore();
  }

  restore() {
    const { text, from } = this.region;
    const { anchor, head } = this.source.state.selection.main;
    const offset = (pos) => Math.max(0, Math.min(text.length, pos - from));
    this.receiving = true;
    try {
      this.view.dispatch({
        changes: this.view.state.doc.toString() === text ? [] : { from: 0, to: this.view.state.doc.length, insert: text },
        selection: { anchor: offset(anchor), head: offset(head) },
      });
    } finally {
      this.receiving = false;
    }
  }

  history(redo) {
    const applied = this.undoManager?.[redo ? 'redo' : 'undo']() != null;
    if (!this.closed && applied) this.restore();
    return applied;
  }

  indent(increase) {
    return (increase ? indentMore : indentLess)(this.view);
  }

  format() {
    return false;
  }

  finish(refresh = true) {
    if (this.closed) return;
    this.closed = true;
    this.undoManager?.stopCapturing();
    this.view.destroy();
    this.panel?.remove();
    this.code?.replaceChildren(...this.original);
    return this.onFinish(refresh && this.changed);
  }
}

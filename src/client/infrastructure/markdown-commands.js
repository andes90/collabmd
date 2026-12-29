import { snippet, startCompletion } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { EditorSelection, Prec } from '@codemirror/state';
import { keymap, ViewPlugin } from '@codemirror/view';

import { EditorSuggestionMenu } from './editor-suggestion-menu.js';
import { createMarkdownToolbarEdit } from '../domain/markdown-formatting.js';

export const shortcuts = {
  'Mod-b': 'bold',
  'Mod-i': 'italic',
  'Mod-Shift-s': 'strikethrough',
  'Mod-e': 'code',
  'Mod-Shift-k': 'link',
};

const blocks = [
  { label: 'Heading 1', icon: 'H1', description: 'Give the page a title', syntax: '#', action: 'heading-1', aliases: 'h1 title' },
  { label: 'Heading 2', icon: 'H2', description: 'Start a new section', syntax: '##', action: 'heading-2', aliases: 'h2 section' },
  { label: 'Heading 3', icon: 'H3', description: 'Add a subsection', syntax: '###', action: 'heading-3', aliases: 'h3 subsection' },
  { label: 'Bullet list', icon: 'bullets', description: 'Group related points', syntax: '-', action: 'bullet-list', aliases: 'unordered ul' },
  { label: 'Numbered list', icon: 'numbers', description: 'Show steps in order', syntax: '1.', action: 'numbered-list', aliases: 'ordered ol steps' },
  { label: 'Task list', icon: 'tasks', description: 'Track work with checkboxes', syntax: '- [ ]', action: 'task-list', aliases: 'checklist checkbox todo' },
  { label: 'Quote', icon: 'quote', description: 'Set a passage apart', syntax: '>', action: 'quote', aliases: 'blockquote citation' },
  { label: 'Code block', icon: 'code', description: 'Preserve code and indentation', syntax: '```', aliases: 'snippet fence',
    template: '```\n#{code}\n```' },
  { label: 'Wiki-link', icon: 'link', description: 'Link to another note', syntax: '[[ ]]', action: 'wiki-link', aliases: 'note page',
    template: '[[#{Note}]]' },
  { label: 'Embed file', icon: 'flow', description: 'Show a diagram, image or Base view', syntax: '![[ ]]', action: 'embed',
    aliases: 'image picture attachment drawing excalidraw drawio base', template: '![[' },
  { label: 'Mermaid', icon: 'flow', description: 'Draw a flowchart from text', syntax: '```mermaid', aliases: 'diagram chart graph flowchart',
    template: '```mermaid\ngraph TD\n  #{A --> B}\n```' },
  { label: 'PlantUML', icon: 'sequence', description: 'Start a sequence diagram', syntax: '```plantuml', aliases: 'diagram uml puml sequence',
    template: '```plantuml\n@startuml\n#{Alice -> Bob: Hello}\n@enduml\n```' },
].map((block) => ({
  ...block,
  insert: snippet(block.template ?? block.syntax + ' '),
  search: block.label.toLowerCase().replace(/[ -]/gu, ''),
}));

export function slashCommands({ state, pos, preview = false }) {
  const line = state.doc.lineAt(pos);
  const prefix = preview ? /^(?:[-+*]|\d+[.)])[ \t]+(?:\[[ xX]\] )?/u.exec(line.text)?.[0] ?? '' : '';
  const text = line.text.slice(prefix.length);
  if (line.to !== pos || !/^\/[\w-]*$/u.test(text)) return null;
  for (let node = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') return null;
  }
  const query = text.slice(1).toLowerCase().replace(/-/gu, '');
  const options = blocks.filter((item) => item.search.includes(query)
    || item.aliases.split(' ').some((alias) => alias.startsWith(query)));
  return { start: line.from, options };
}

const inlineActions = new Map([
  ['StrongEmphasis', 'bold'],
  ['Emphasis', 'italic'],
  ['Strikethrough', 'strikethrough'],
  ['InlineCode', 'code'],
]);

export function selectionMarks(state) {
  const { from, to } = state.selection.main;
  if (from === to) return null;
  const marks = [];
  for (let node = syntaxTree(state).resolveInner(from, 1); node; node = node.parent) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') return null;
    const action = inlineActions.get(node.name);
    if (action && node.to >= to) marks.push(action);
  }
  return marks;
}

// Selecting visible text can leave the hidden delimiters just outside the
// selection. A second press should remove those marks, not nest another pair.
export function getActionEdit(state, text, range, action) {
  if (!range.empty) {
    for (let node = syntaxTree(state).resolveInner(range.from, 1); node; node = node.parent) {
      if (inlineActions.get(node.name) === action
        && node.firstChild?.to === range.from && node.lastChild?.from === range.to) {
        const insert = text.slice(range.from, range.to);
        return { from: node.from, to: node.to, insert, anchor: node.from, head: node.from + insert.length };
      }
    }
  }
  return createMarkdownToolbarEdit(text, range, action);
}

export function applyMarkdownAction(view, action) {
  if (!view || view.state.readOnly) return false;
  const { state } = view;
  const text = state.doc.toString();
  const spec = state.changeByRange((range) => {
    const edit = getActionEdit(state, text, range, action);
    if (!edit) return { range };
    const { from, to, insert, anchor, head } = edit;
    return { changes: { from, to, insert }, range: EditorSelection.range(anchor, head) };
  });
  if (spec.changes.empty) return false;
  view.dispatch({ ...spec, scrollIntoView: true, userEvent: 'input' });
  view.focus();
  return true;
}

const sourceCommands = ViewPlugin.fromClass(class {
  constructor(view) {
    this.menu = new EditorSuggestionMenu(view.contentDOM, 'sourceCommands', () => view.coordsAtPos(this.start));
  }

  update({ view, transactions, selectionSet, docChanged }) {
    if (!selectionSet && !docChanged) return;
    const { state } = view;
    const pos = state.selection.main.head;
    const typed = transactions.some((tr) => tr.isUserEvent('input.type') || tr.isUserEvent('delete.backward'));
    const result = typed && view.hasFocus && state.selection.main.empty && slashCommands({ state, pos });
    if (!result) return this.menu.close();
    this.start = result.start;
    this.menu.show(result, (item) => {
      item.insert(view, item, result.start, pos);
      if (item.action === 'embed') startCompletion(view);
    });
  }

  destroy() {
    this.menu.close();
  }
}, {
  eventHandlers: {
    keydown(event) { return this.menu.keydown(event); },
    blur() { this.menu.close(); },
  },
});

export const markdownCommands = [
  keymap.of(Object.entries(shortcuts).map(([key, action]) => ({
    key, run: (view) => applyMarkdownAction(view, action),
  }))),
  Prec.highest(sourceCommands),
];

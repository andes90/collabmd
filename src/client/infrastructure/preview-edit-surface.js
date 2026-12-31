import { Extension, Node } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import { ReplaceStep } from '@tiptap/pm/transform';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

import { inlineContent, previewRow } from '../domain/preview-text.js';
import { matchWikiEmbed } from '../domain/wiki-embed.js';
import { readTable, tableExtensions } from './preview-table.js';

const excluded = 'img, iframe, input:not([data-task-checkbox]), .diagram-preview-shell, .katex, pre, table, blockquote';

function readBlock(element, doc, rows) {
  // Only project quotes with a single paragraph. Nested and compound
  // quotes keep the original renderer and its Markdown editing control.
  if (element.matches('blockquote:not([hidden])')) {
    const paragraph = element.querySelector(':scope > p');
    if (paragraph && paragraph.dataset.sourceLine === element.dataset.sourceLine
      && paragraph.dataset.sourceLineEnd === element.dataset.sourceLineEnd && !paragraph.querySelector(excluded)) {
      return readText(paragraph, doc, rows, 'quote');
    }
  }
  if (element.hidden || element.matches(excluded) || element.querySelector(excluded)) return null;
  if (element.matches('ul, ol')) {
    const content = [];
    for (const li of element.children) {
      const body = li.querySelector(':scope > p') ?? li;
      const nested = li.querySelector(':scope > ul, :scope > ol');
      if (li.querySelectorAll(':scope > p').length > 1 || li.querySelectorAll(':scope > ul, :scope > ol').length > 1) return null;
      const item = readText(body, doc, rows, 'li', nested);
      if (!item) return null;
      const { task } = rows.at(-1);
      if ((task !== null) !== li.matches('.task-list-item')) return null;
      const children = [item];
      if (nested) {
        const list = readBlock(nested, doc, rows);
        if (!list) return null;
        children.push(list);
      }
      content.push({ type: 'listItem', attrs: { loose: body !== li, task }, content: children });
    }
    return { type: element.localName === 'ol' ? 'orderedList' : 'bulletList', attrs: { start: element.start }, content };
  }
  if (!element.matches('p, h1, h2, h3, h4, h5, h6')) return null;
  return readText(element, doc, rows, element.localName);
}

function readText(block, doc, rows, kind, nested) {
  const first = Number(block.dataset.sourceLine);
  let last = nested ? Number(nested.dataset.sourceLine) - 1 : Number(block.dataset.sourceLineEnd);
  if (!first || !last || first > last || last > doc.lines) return null;
  while (last > first && !doc.line(last).text.trim()) last--;
  const start = doc.line(first).from;
  const source = doc.sliceString(start, doc.line(last).to);
  if (kind === 'quote' && /\n(?!> )/u.test(source)) return null;
  const row = previewRow(source, start, kind);
  // The checkbox and the space before the rendered label are outside the
  // editable text. Measure clicks and selections from the label itself.
  const element = block.querySelector(':scope > .task-list-label') ?? block;
  const controls = element.querySelector('.preview-heading-link-button')?.textContent ?? '';
  const label = element.textContent.slice(0, nested && element.contains(nested)
    ? element.textContent.length - nested.textContent.length : element.textContent.length - controls.length);
  if ((kind === 'li' && !row.marker) || row.inline.text.length !== (nested ? label.trimEnd() : label).length) return null;
  rows.push({ ...row, element, block, id: first });
  return {
    type: kind.startsWith('h') ? 'heading' : kind === 'quote' ? 'quote' : 'paragraph',
    attrs: { sourceId: first, level: Number(kind[1]) },
    content: inlineContent(row.inline, label),
  };
}

function endpoint(rows, node, offset) {
  const row = rows.findLast((item) => item.element.contains(node));
  if (!row) return null;
  const range = document.createRange();
  range.setStart(row.element, 0);
  range.setEnd(node, offset);
  const visible = range.toString().length;
  let index = visible;
  if (index > row.inline.text.length) return null;
  for (const run of row.inline.runs) {
    if (run.to <= visible && (run.link || run.end - run.start !== run.value.length)) index -= run.value.length - 1;
  }
  return { row, index };
}

function collectLinks(row, links) {
  const runs = row.inline.runs.filter((run) => run.link);
  if (!runs.length) return;

  // Preserve DOM order for repeated labels with different targets.
  const byLabel = Map.groupBy(row.element.querySelectorAll('a'), (anchor) => anchor.textContent);
  for (const run of runs) {
    const link = byLabel.get(run.value)?.find((anchor) => anchor.dataset.wikiTarget
      ? run.link.startsWith('[[' + anchor.dataset.wikiTarget)
      : run.link.includes('(' + anchor.getAttribute('href') + ')'));
    if (link) links.set(run.link, link);
  }
}

// A native selection only needs the top-level blocks it crosses. Keep intervening
// protected blocks so the bridge still rejects selections across source boundaries.
export function readPreviewRange(host, doc, schema, range) {
  const blockAt = (node) => {
    while (node && node !== host && node.parentNode !== host) node = node.parentNode;
    return node !== host && node?.nodeType === 1 ? node : null;
  };
  const first = blockAt(range.startContainer);
  const last = blockAt(range.endContainer);
  if (!first || !last) return null;
  const children = [];
  for (let block = first; block; block = block.nextElementSibling) {
    children.push(block);
    if (block === last) break;
  }
  return projectBlocks(children, doc, schema);
}

// Each render invalidates the projection. Between renders, the source can
// change and folding can update visibility in place.
export function readPreview(host, doc, schema, previous) {
  const children = [...host.children];
  if (previous?.source === doc && previous.children.length === children.length
    && children.every((child, i) => child === previous.children[i] && child.hidden === previous.hidden[i])) {
    return previous;
  }
  return projectBlocks(children, doc, schema);
}

function projectBlocks(children, doc, schema) {
  const work = preparePreview(children, doc, schema);
  let step = work.next();
  while (!step.done) step = work.next();
  return step.value;
}

// Yield between batches so speculative work can stop at the idle deadline.
// Record visibility when each block is read, in case a fold changes mid-pass.
export function* preparePreview(children, doc, schema) {
  const content = [];
  const rows = [];
  const elements = [];
  const hidden = [];
  const links = new Map();
  const tables = new Map();
  let segment = 0;
  for (const element of children) {
    if (hidden.length && hidden.length % 32 === 0) yield;
    hidden.push(element.hidden);
    if (element.matches('[data-preview-source-action]')) continue;
    const group = [];
    const table = element.matches('.table-wrapper') && element.querySelector(':scope > table[data-source-line]');
    const node = table && !element.hidden ? readTable(table, doc, group) : readBlock(element, doc, group);
    if (node && table) tables.set(node.attrs.line, table);
    if (!node) {
      content.push({ type: 'renderedBlock', attrs: { index: elements.length } });
      elements.push(element);
      segment++;
      continue;
    }
    // Reference definitions and other invisible syntax have no DOM node.
    // A selection crossing them must still respect their source boundary.
    const preceding = rows.at(-1);
    if (!table && preceding?.group === segment && doc.sliceString(preceding.end, group[0].start).trim()) {
      const boundary = document.createElement('div');
      boundary.hidden = true;
      content.push({ type: 'renderedBlock', attrs: { index: elements.length } });
      elements.push(boundary);
      segment++;
    }
    for (const row of group) {
      collectLinks(row, links);
      row.group = table ? ++segment : segment;
      rows.push(row);
    }
    if (table) segment++;
    content.push(node);
  }
  const headings = new Map(rows.filter((row) => row.kind.startsWith('h')).map((row) => [row.id, row.element]));
  const projected = schema.nodeFromJSON({ type: 'doc', content });
  return {
    doc: projected, rows, elements, links, tables, headings, protectedIds: protectedBlocks(projected),
    source: doc, children, hidden,
  };
}

// Capture direction before switching away from the original rendered DOM.
export function readSelection(rows, block, event) {
  const selection = window.getSelection();
  let anchor;
  let head;
  if (event.type === 'keydown' || selection.isCollapsed) {
    const row = rows.find((item) => (item.block ?? item.element) === block);
    if (!row) return null;
    if (event.type !== 'keydown') {
      const { clientX: x, clientY: y } = event;
      const caret = document.caretPositionFromPoint?.(x, y);
      const fallback = !caret && document.caretRangeFromPoint?.(x, y);
      const hit = caret ? endpoint(rows, caret.offsetNode, caret.offset)
        : fallback && endpoint(rows, fallback.startContainer, fallback.startOffset);
      if (hit?.row === row) anchor = hit;
    }
    anchor ??= { row, index: 0 };
    head = anchor;
  } else {
    anchor = endpoint(rows, selection.anchorNode, selection.anchorOffset);
    head = endpoint(rows, selection.focusNode, selection.focusOffset);
    if (!anchor || !head || anchor.row.group !== head.row.group) return null;
  }
  return { anchor, head };
}

function protectedBlocks(doc) {
  const ids = [];
  doc.descendants((node) => {
    if (node.type.name === 'renderedBlock') ids.push('block:' + node.attrs.index);
    if (node.type.name === 'previewTable') ids.push('table:' + node.attrs.line);
    if (node.type.name === 'previewCell') ids.push('cell:' + node.attrs.sourceId);
    return !node.isTextblock;
  });
  return ids;
}

export function toggleTask(view, pos) {
  const { tr, doc } = view.state;
  const task = doc.nodeAt(pos)?.attrs.task;
  if (task == null) return false;
  view.dispatch(tr.setNodeAttribute(pos, 'task', task === ' ' ? 'x' : ' ').setMeta('taskToggle', true));
  return true;
}

function taskCheckbox(node, pos) {
  const checked = node.attrs.task !== ' ';
  const label = node.firstChild.textContent || 'Task';
  return Decoration.widget(pos + 1, (view, getPos) => {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = checked;
    input.setAttribute('aria-label', label);
    input.addEventListener('mousedown', (event) => event.preventDefault());
    input.addEventListener('change', () => {
      // Read the live position so inserting or indenting a task above this
      // one never changes which item gets checked.
      const at = getPos();
      if (at != null) toggleTask(view, at - 1);
    });
    return input;
  }, { key: 'task-' + checked + '-' + label, side: -1, stopEvent: () => true });
}

function previewWidgets(doc, headings) {
  const widgets = [];
  doc.descendants((node, pos) => {
    if (node.type.name === 'listItem' && node.attrs.task !== null) widgets.push(taskCheckbox(node, pos));
    return !node.isTextblock;
  });
  doc.forEach((node, pos) => {
    if (node.type.name !== 'heading') return;
    const heading = headings.get(node.attrs.sourceId);
    if (!heading) return;
    for (const button of heading.querySelectorAll('button')) {
      const side = button.classList.contains('preview-heading-fold-button') ? -1 : 1;
      widgets.push(Decoration.widget(pos + 1 + (side < 0 ? 0 : node.content.size),
        () => button.cloneNode(true), { side, key: heading.id + side }));
    }
  });
  return DecorationSet.create(doc, widgets);
}

function updatePreviewWidgets(tr, widgets, headings) {
  if (!tr.docChanged) return widgets;
  // Typing within one text block can only change the enclosing task label.
  // Map the other controls through the edit, rebuilding for structural changes.
  const [step] = tr.steps;
  if (tr.steps.length === 1 && step instanceof ReplaceStep && !step.slice.openStart && !step.slice.openEnd) {
    const start = tr.before.resolve(step.from);
    if (start.parent.isTextblock && step.to <= start.end()) {
      const mapped = widgets.map(tr.mapping, tr.doc);
      if (start.node(-1).attrs.task == null) return mapped;
      const pos = start.before(-1);
      const previous = mapped.find(pos + 1, pos + 1);
      return mapped.remove(previous).add(tr.doc, [taskCheckbox(tr.doc.nodeAt(pos), pos)]);
    }
  }
  return previewWidgets(tr.doc, headings);
}

export function previewExtensions(surface) {
  // The renderer owns the read-only DOM, including asynchronous hydration.
  // Keep it inside an opaque NodeView so those mutations never become edits.
  const display = Node.create({
    name: 'previewDisplay', group: 'block', atom: true, selectable: false,
    renderHTML: () => ['div'],
    addNodeView: () => () => ({
      dom: surface.host, ignoreMutation: () => true, stopEvent: () => true,
    }),
  });
  const rendered = Node.create({
    name: 'renderedBlock', group: 'block', atom: true, isolating: true, selectable: false,
    addAttributes: () => ({ index: { rendered: false } }),
    renderHTML: () => ['div'],
    addNodeView: () => ({ node }) => {
      const dom = surface.projection.elements[node.attrs.index];
      return { dom, ignoreMutation: () => true, stopEvent: () => true };
    },
  });
  const quote = Node.create({
    name: 'quote', group: 'block', content: 'inline*',
    renderHTML: ({ HTMLAttributes }) => ['blockquote', ['p', HTMLAttributes, 0]],
  });
  const token = Node.create({
    name: 'previewToken', group: 'inline', inline: true, atom: true, selectable: false,
    addAttributes: () => ({ raw: { rendered: false }, label: { rendered: false } }),
    renderHTML: ({ node }) => ['span', node.attrs.label],
    renderText: ({ node }) => node.attrs.label,
    addNodeView: () => ({ node, view, getPos }) => {
      const embed = matchWikiEmbed(node.attrs.raw);
      if (embed) {
        const { dom, destroy } = surface.renderEmbed(embed);
        // Loading a diagram can push the caret below the visible pane.
        // Follow it only while the user is still typing beside this embed.
        const observer = new ResizeObserver(() => {
          const { state } = view;
          const { $head, empty } = state.selection;
          const pos = getPos();
          if (!view.hasFocus() || !empty || pos == null) return;
          if ($head.nodeBefore === node || $head.start() === pos + node.nodeSize + 2) {
            view.dispatch(state.tr.scrollIntoView());
          }
        });
        observer.observe(dom);
        return {
          dom, ignoreMutation: () => true, stopEvent: () => true,
          destroy() { observer.disconnect(); destroy(); },
        };
      }
      const { links } = surface.projection;
      // A link inserted while editing has no rendered anchor to clone yet.
      if (!links.has(node.attrs.raw) && node.attrs.raw.startsWith('[[')) {
        const dom = document.createElement('a');
        dom.className = 'wiki-link';
        dom.href = '#';
        dom.dataset.wikiTarget = node.attrs.raw.slice(2, -2).split('|')[0].trim();
        dom.textContent = dom.title = node.attrs.label;
        return { dom };
      }
      const dom = links.get(node.attrs.raw)?.cloneNode(true) ?? document.createElement('span');
      if (!dom.childNodes.length) dom.textContent = node.attrs.label;
      return { dom };
    },
  });
  const metadata = Extension.create({
    name: 'previewMarkdown',
    addGlobalAttributes: () => [
      // A root-level node decoration per heading makes ProseMirror scan all
      // heading IDs for every block on each keystroke. The ID is static.
      { types: ['paragraph', 'heading', 'quote'], attributes: { sourceId: {
        default: null, keepOnSplit: false,
        renderHTML: ({ sourceId, level }) => {
          if (!sourceId) return {};
          const heading = level && surface.projection?.headings.get(sourceId);
          return heading ? { 'data-source-line': sourceId, id: heading.id } : { 'data-source-line': sourceId };
        },
      } } },
      { types: ['bold', 'italic', 'strike', 'code'], attributes: { delimiter: { default: null, rendered: false } } },
      { types: ['listItem'], attributes: {
        loose: { default: false, renderHTML: ({ loose }) => loose ? { 'data-loose': 'true' } : {} },
        task: { default: null, parseHTML: () => null,
          renderHTML: ({ task }) => task === null ? {} : { class: 'task-list-item' } },
      } },
      { types: ['hardBreak'], attributes: { raw: { default: '  \n', rendered: false } } },
    ],
    addProseMirrorPlugins: () => [new Plugin({
      // Typing the closing brackets or pasting a complete embed should
      // produce the same atomic node as accepting a suggestion.
      appendTransaction(transactions, _old, state) {
        if (!transactions.some((tr) => tr.docChanged) || !state.selection.empty) return null;
        const { $head } = state.selection;
        const before = $head.nodeBefore;
        if (!before?.text?.endsWith(']]') || before.marks.some((mark) => mark.type.name === 'code')) return null;
        const raw = before.text.slice(before.text.lastIndexOf('![['));
        const match = matchWikiEmbed(raw);
        if (!match) return null;
        const token = state.schema.nodes.previewToken.create({ raw, label: match[1] }, null, before.marks);
        return state.tr.replaceWith($head.pos - raw.length, $head.pos, token);
      },
      filterTransaction(tr) {
        if (!tr.docChanged) return true;
        const before = surface.projection?.protectedIds;
        if (!before?.length) return true;
        const ids = protectedBlocks(tr.doc);
        return ids.length === before.length && ids.every((id, i) => id === before[i]);
      },
      // Selection-only transactions keep the existing checkboxes and heading controls.
      state: {
        init: (_config, state) => previewWidgets(state.doc, surface.projection?.headings),
        apply: (tr, widgets) => updatePreviewWidgets(tr, widgets, surface.projection?.headings),
      },
      props: {
        decorations(state) { return this.getState(state); },
      },
    })],
  });
  return [display, rendered, quote, token, metadata, ...tableExtensions(surface)];
}

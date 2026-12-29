import { Node } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';

import { inlineContent, previewRow } from '../domain/preview-text.js';

// The delimiter row, optional outer pipes and padding stay in the source gaps
// between cells. Only literal cell bodies participate in rich-text edits.
export function cellRanges(line) {
  const ranges = [];
  const text = line.text;
  let start = text.search(/\S/u);
  if (start < 0) return ranges;
  if (text[start] === '|') start++;
  for (let i = start; i <= text.length; i++) {
    if (i < text.length && (text[i] !== '|' || text[i - 1] === '\\')) continue;
    const raw = text.slice(start, i);
    if (i === text.length && !raw.trim() && ranges.length) break;
    const padding = raw.trim() ? raw.length - raw.trimStart().length : Math.ceil(raw.length / 2);
    ranges.push({ start: line.from + start + padding, value: raw.trim() });
    start = i + 1;
  }
  return ranges;
}

export function readTable(table, doc, rows) {
  const content = [];
  for (const section of table.children) {
    const sectionRows = [];
    for (const tr of section.rows) {
      const line = Number(tr.dataset.sourceLine);
      if (!line || line > doc.lines) return null;
      const ranges = cellRanges(doc.line(line));
      if (ranges.length !== tr.cells.length) return null;
      const cells = [];
      for (const [index, element] of Array.from(tr.cells).entries()) {
        const { value, start } = ranges[index];
        const row = previewRow(value, start, 'p');
        if (row.inline.text.length !== element.textContent.length) return null;
        const id = start + 1;
        rows.push({ ...row, id, element });
        const attrs = { sourceId: id, header: element.localName === 'th', style: element.style.cssText };
        cells.push({ type: 'previewCell', attrs, content: inlineContent(row.inline, element.textContent) });
      }
      sectionRows.push({ type: 'previewRow', attrs: { line }, content: cells });
    }
    content.push({ type: section.localName === 'thead' ? 'previewHead' : 'previewBody', content: sectionRows });
  }
  return { type: 'previewTable', attrs: { line: Number(table.dataset.sourceLine) }, content };
}

export function tableExtensions(surface) {
  const container = (name, content, tag) => Node.create({
    name, content, isolating: true,
    renderHTML: () => [tag, 0],
  });
  return [
    Node.create({
      name: 'previewTable', group: 'block', content: 'previewHead previewBody?', isolating: true,
      addAttributes: () => ({ line: { rendered: false } }),
      renderHTML: () => ['table', 0],
      addNodeView: () => ({ node }) => {
        const table = surface.projection.tables.get(node.attrs.line);
        const dom = table.parentElement.cloneNode(false);
        const contentDOM = table.cloneNode(false);
        const action = table.parentElement.querySelector(':scope > [data-preview-source-action]')?.cloneNode(true);
        if (action) {
          action.contentEditable = 'false';
          dom.append(action);
        }
        dom.append(contentDOM);
        return { dom, contentDOM };
      },
    }),
    container('previewHead', 'previewRow+', 'thead'),
    container('previewBody', 'previewRow+', 'tbody'),
    Node.create({
      name: 'previewRow', content: 'previewCell+', isolating: true,
      addAttributes: () => ({ line: { rendered: false } }),
      renderHTML: ({ node }) => ['tr', { 'data-source-line': node.attrs.line }, 0],
    }),
    Node.create({
      name: 'previewCell', content: 'inline*', isolating: true,
      addAttributes: () => ({ sourceId: { rendered: false }, header: { rendered: false }, style: { rendered: false } }),
      renderHTML: ({ node }) => [node.attrs.header ? 'th' : 'td', { style: node.attrs.style }, 0],
    }),
  ];
}

export function moveCell(view, rows, event) {
  const { state } = view;
  const index = rows.findIndex((row) => row.node === state.selection.$head.parent);
  const table = state.selection.$head.node(-3);
  const step = event.key === 'Enter' ? state.selection.$head.node(-1).childCount : 1;
  const next = rows[index + (event.shiftKey ? -step : step)];
  if (next?.node.type.name !== 'previewCell' || state.doc.resolve(next.pos).node(-3) !== table) return event.key === 'Enter';
  const selection = TextSelection.create(state.doc, next.pos, next.pos + next.node.content.size);
  view.dispatch(state.tr.setSelection(selection).scrollIntoView());
  return true;
}

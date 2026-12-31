import { Text } from '@codemirror/state';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { expect, it, vi } from 'vitest';

import { PreviewCursors } from '../../src/client/infrastructure/preview-cursors.js';
import { PreviewEditor } from '../../src/client/infrastructure/preview-editor.js';
import { previewExtensions, readPreview, readPreviewRange } from '../../src/client/infrastructure/preview-edit-surface.js';

const schema = getSchema([StarterKit, ...previewExtensions({ rows: [] })]);

it('prepares large previews in idle slices and checks visibility and source again on activation', () => {
  let idle;
  const cancel = vi.fn();
  vi.stubGlobal('requestIdleCallback', (callback) => { idle = callback; return 1; });
  vi.stubGlobal('cancelIdleCallback', cancel);
  const host = document.createElement('div');
  document.body.append(host);
  const lines = Array.from({ length: 150 }, (_, i) => 'Text ' + i);
  const doc = Text.of(lines);
  host.innerHTML = lines.map((text, i) =>
    `<p class="preview-editable" data-source-line="${i + 1}" data-source-line-end="${i + 1}">${text}</p>`).join('');
  const editor = new PreviewEditor(host);
  try {
    editor.resetProjection(doc);
    expect(idle).toBeUndefined();
    host.dispatchEvent(new PointerEvent('pointermove'));
    let budget = 1;
    idle({ timeRemaining: () => budget-- > 0 ? 10 : 0 });
    expect(editor.projection).toBeNull();
    host.firstElementChild.hidden = true;
    editor.stopPreparing(doc);
    expect(cancel).toHaveBeenCalled();
    const target = host.lastElementChild;
    const event = { type: 'keydown' };
    const { preview } = editor.projectSelection(doc, target, event);
    expect(preview.rows).toHaveLength(149);
    expect(preview.elements).toEqual([host.firstElementChild]);
    editor.resetProjection(doc);
    host.dispatchEvent(new PointerEvent('pointermove'));
    for (let i = 0; i < 6 && editor.stopPreparing; i++) idle({ timeRemaining: () => 10 });
    expect(editor.stopPreparing).toBeNull();
    expect(editor.projectSelection(doc, target, event).preview).toBe(editor.projection);
    const next = Text.of(lines);
    expect(editor.projectSelection(next, target, event).preview.source).toBe(next);
  } finally {
    editor.destroy();
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('reads each anchor label once when opening a link-heavy paragraph', () => {
  const labels = Array.from({ length: 100 }, (_, i) => `Note ${i}`);
  const host = document.createElement('div');
  const paragraph = document.createElement('p');
  paragraph.dataset.sourceLine = '1';
  paragraph.dataset.sourceLineEnd = '1';
  host.append(paragraph);
  let reads = 0;
  const anchors = labels.map((label) => {
    const anchor = document.createElement('a');
    anchor.dataset.wikiTarget = label;
    anchor.textContent = label;
    Object.defineProperty(anchor, 'textContent', {
      get() {
        reads++;
        return label;
      },
    });
    paragraph.append(anchor);
    return anchor;
  });

  const raw = labels.map((label) => `[[${label}]]`);
  const { links } = readPreview(host, Text.of([raw.join('')]), schema);
  expect(links.size).toBe(labels.length);
  raw.forEach((key, i) => expect(links.get(key)).toBe(anchors[i]));
  expect(reads).toBeLessThanOrEqual(labels.length);
});

it('keeps the first matching wiki target or href when labels repeat', () => {
  const host = document.createElement('div');
  host.innerHTML = '<p data-source-line="1" data-source-line-end="1">'
    + '<a href="/a">More</a> <a data-wiki-target="Guide">More</a> '
    + '<a href="/b">More</a> <a href="/a">More</a> <a data-wiki-target="Guide">More</a></p>';
  const doc = Text.of(['[More](/a) [[Guide#Intro|More]] [More](/b) [More](/a) [[Guide|More]]']);
  const { links } = readPreview(host, doc, schema);
  const [first, wiki, second] = host.querySelectorAll('a');
  expect(links.get('[More](/a)')).toBe(first);
  expect(links.get('[More](/b)')).toBe(second);
  expect(links.get('[[Guide#Intro|More]]')).toBe(wiki);
  expect(links.get('[[Guide|More]]')).toBe(wiki);
});

it('projects only the selected blocks and keeps protected boundaries between them', () => {
  const host = document.createElement('div');
  host.innerHTML = '<p data-source-line="1" data-source-line-end="1">Before</p>'
    + '<p data-source-line="3" data-source-line-end="3"><strong>First</strong></p>'
    + '<hr><p data-source-line="7" data-source-line-end="7">Last</p>'
    + '<p data-source-line="9" data-source-line-end="9">After</p>';
  const doc = Text.of(['Before', '', '**First**', '', '---', '', 'Last', '', 'After']);
  const range = document.createRange();
  range.setStart(host.querySelector('strong').firstChild, 1);
  range.setEnd(host.children[3].firstChild, 3);
  const { rows, children } = readPreviewRange(host, doc, schema, range);
  expect(children).toEqual([...host.children].slice(1, 4));
  expect(rows.map((row) => row.from)).toEqual([doc.line(3).from, doc.line(7).from]);
  expect(rows[0].inline.runs[0].start).toBe(2);
  expect(rows[0].group).not.toBe(rows[1].group);
});

it('reuses comment ranges during scrolling and remaps after edits and preview replacement', () => {
  const pane = document.createElement('div');
  const host = document.createElement('div');
  pane.append(host);
  host.innerHTML = '<p data-source-line="1" data-source-line-end="1">Note Note</p>';
  let doc = Text.of(['Note Note']);
  const cursors = new PreviewCursors(host, {
    awareness: { on() {}, off() {}, getStates: () => new Map() },
    viewAdapter: { editorContainer: document.createElement('div'), getDoc: () => doc },
  });
  try {
    const anchor = { startIndex: 5, endIndex: 9 };
    const range = cursors.range(anchor);
    expect(range.startOffset).toBe(5);
    expect(cursors.range(anchor)).toBe(range);
    anchor.startIndex = 0;
    anchor.endIndex = 4;
    expect(cursors.range(anchor).startOffset).toBe(0);
    doc = Text.of(['**Note** Note']);
    expect(cursors.range(anchor).toString()).toBe('No');
    host.replaceChildren(host.firstChild.cloneNode(true));
    cursors.refresh();
    expect(cursors.range(anchor).startContainer).toBe(host.firstChild.firstChild);
  } finally {
    cursors.destroy();
  }
});

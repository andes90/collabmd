import assert from 'node:assert/strict';
import test from 'node:test';

import { Text } from '@codemirror/state';
import { getSchema } from '@tiptap/core';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { splitListItem } from '@tiptap/pm/schema-list';
import StarterKit from '@tiptap/starter-kit';

import {
  editorOffset, encodeInline, inlineContent, previewRow, projectInline, sourceOffset, textChange,
} from '../../src/client/domain/preview-text.js';
import { previewExtensions } from '../../src/client/infrastructure/preview-edit-surface.js';
import { PreviewMarkdownBridge } from '../../src/client/infrastructure/preview-markdown-bridge.js';

const schema = getSchema([StarterKit, ...previewExtensions({ rows: [] })]);

function paragraph(raw) {
  return schema.nodeFromJSON({ type: 'paragraph', content: inlineContent(projectInline(raw)) });
}

function apply(text, edit) {
  return text.slice(0, edit.from) + edit.insert + text.slice(edit.to);
}

test('preview offsets retain the original spelling of links, escapes, emoji and arrows', () => {
  const raw = 'See [[Doc|Guide]] -> :rocket: and [docs](https://example.com) \\*';
  const model = projectInline(raw);
  assert.equal(model.text, 'See Guide → 🚀 and docs *');
  const encoded = encodeInline(paragraph(raw));
  assert.equal(encoded.raw, raw);
  for (const span of encoded.spans) {
    assert.equal(sourceOffset(encoded, span.offset), span.start);
    assert.equal(editorOffset(encoded, span.end), span.offset + span.size);
  }
  const change = textChange(0, raw, raw.replace('->', 'to'));
  assert.equal(apply(raw, change), raw.replace('->', 'to'));
  assert.deepEqual(textChange(0, 'a🚀b', 'a🚁b'), { from: 1, to: 3, insert: '🚁' });
});

test('inline content keeps nested marks in source order across tokens and adjacent boundaries', () => {
  const model = projectInline('**_a_ [[B|Link]] ~~x~~** b __`c` :rocket:__ *z*');
  const parts = inlineContent(model);
  assert.deepEqual(parts.map((part) => [
    part.text ?? part.attrs.label,
    part.marks.map((mark) => mark.attrs.delimiter),
  ]), [
    ['a', ['**', '_']], [' ', ['**']], ['Link', ['**']], [' ', ['**']], ['x', ['**', '~~']],
    [' b ', []], ['c', ['__', '`']], [' ', ['__']], ['🚀', ['__']], [' ', []], ['z', ['*']],
  ]);
});

test('inline content skips expired formatting as it advances through long paragraphs', () => {
  const model = projectInline('**term**: definition. '.repeat(100));
  const first = model.marks[0];
  let reads = 0;
  model.marks[0] = { ...first, get from() { reads++; return first.from; } };
  const parts = inlineContent(model);
  assert.equal(parts.filter((part) => part.marks.length).length, 100);
  assert.equal(reads, 1);
});

test('replacing visible text balances delimiters even when only one endpoint is inside a mark', () => {
  const doc = schema.node('doc', null, [paragraph('Before **bold** after')]);
  function edit(start, end, text) {
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, start + 1, end + 1) });
    const tr = text ? state.tr.replaceSelectionWith(schema.text(text), start === 7) : state.tr.deleteSelection();
    return encodeInline(tr.doc.firstChild).raw;
  }
  assert.equal(edit(0, 11, 'EDIT'), 'EDIT after');
  assert.equal(edit(0, 9, 'EDIT'), 'EDIT**ld** after');
  assert.equal(edit(9, 17, 'EDIT'), 'Before **bo**EDIT');
  assert.equal(edit(7, 11, 'EDIT'), 'Before **EDIT** after');
  assert.equal(edit(7, 11, ''), 'Before  after');
  assert.equal(edit(7, 8, ''), 'Before **old** after');
});

test('splitting a marked list or heading preserves its markers and closing hashes', () => {
  for (const [raw, kind, index, expected] of [
    ['9. **test**', 'li', 2, '9. **te**\n10. **st**'],
    ['- **test**', 'li', 0, '- \n- **test**'],
    ['## Test ##', 'h2', 4, '## Test ##\n\n'],
    ['## Test ##', 'h2', 2, '## Te ##\n\nst'],
    ['A `code` test', 'p', 4, 'A `co`\n\n`de` test'],
  ]) {
    const row = previewRow(raw, 0, kind);
    const attrs = { sourceId: 1, level: 2 };
    const body = schema.node(kind === 'h2' ? 'heading' : 'paragraph', attrs, paragraph(row.inline.raw).content);
    const block = kind === 'li' ? schema.node(raw.startsWith('9') ? 'orderedList' : 'bulletList',
      { start: 9 }, [schema.node('listItem', null, [body])]) : body;
    const doc = schema.node('doc', null, [block]);
    const bridge = new PreviewMarkdownBridge(doc, Text.of([raw]), [row]);
    const pos = bridge.rows[0].pos + index;
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, pos) });
    let next;
    if (kind === 'li') splitListItem(schema.nodes.listItem)(state, (tr) => { next = tr.doc; });
    else next = state.tr.split(pos, 1, [{ type: schema.nodes.paragraph }]).doc;
    const changes = bridge.update(next);
    assert.equal(apply(raw, changes[0]), expected);
  }
});

test('keeps whitespace outside emphasis and maps its visible selection back to Markdown', () => {
  const node = schema.node('paragraph', null, [schema.text(' word ', [schema.mark('bold')])]);
  const model = encodeInline(node);
  assert.equal(model.raw, ' **word** ');
  const nested = '**hello _world_ again**';
  assert.equal(encodeInline(paragraph(nested)).raw, nested);
  assert.equal(sourceOffset(model, 1), 3);
  assert.equal(sourceOffset(model, 5, -1), 7);
  assert.equal(sourceOffset(model, 6), 10);
});

test('maps nested ordered tasks and resumes the parent numbering before a protected block', () => {
  const source = Text.of(['7. Outer', '   3. [x] Inner', '   4. Next', '8. Last', '---', 'After']);
  const rows = [1, 2, 3, 4, 6].map((line) => {
    const { text, from } = source.line(line);
    return previewRow(text, from, line === 6 ? 'p' : 'li');
  });
  const nested = schema.node('orderedList', { start: 3 }, [
    schema.node('listItem', { task: 'x' }, [paragraph('Inner')]),
    schema.node('listItem', null, [paragraph('Next')]),
  ]);
  const outer = schema.node('orderedList', { start: 7 }, [
    schema.node('listItem', null, [paragraph('Outer'), nested]),
    schema.node('listItem', null, [paragraph('Last')]),
  ]);
  const doc = schema.node('doc', null, [outer, schema.node('renderedBlock'), paragraph('After')]);
  const bridge = new PreviewMarkdownBridge(doc, source, rows);
  assert.deepEqual(bridge.rows.map(({ number, task, depth }) => [number, task, depth]), [
    [7, null, 2], [3, 'x', 4], [4, null, 4], [8, null, 2], [0, null, 0],
  ]);
  for (const row of rows) {
    const pos = bridge.position(row.from);
    assert.equal(doc.resolve(pos).parent.textContent, row.inline.text);
    assert.deepEqual(bridge.selection({ anchor: pos, head: pos }), { anchor: row.from, head: row.from });
  }
  assert.equal(bridge.position(source.line(5).from), null);
  assert.equal(bridge.position(source.length), doc.content.size - 1);
  assert.equal(bridge.position(source.length + 1), null);
  assert.equal(bridge.selection({ anchor: bridge.position(rows[3].from), head: bridge.position(rows[4].from) }), null);
});

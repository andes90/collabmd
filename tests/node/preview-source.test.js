import assert from 'node:assert/strict';
import test from 'node:test';

import { ChangeSet, Text } from '@codemirror/state';

import { sourceEdits, sourceRegion } from '../../src/client/domain/preview-source.js';

test('a closing delimiter inside pasted code grows only the necessary fence markers', () => {
  const doc = Text.of(['Before', '  ~~~js extra', 'old', ' ~~~~~~  ', 'After']);
  const region = sourceRegion(doc, doc.line(2).from, doc.line(4).to, true);
  const text = 'a\n ~~~~ \nb';
  const { changes, from } = sourceEdits(region, text);
  const updated = ChangeSet.of(changes, doc.length).apply(doc);
  assert.equal(updated.toString(), 'Before\n  ~~~~~js extra\na\n ~~~~ \nb\n ~~~~~~  \nAfter');
  assert.equal(updated.sliceString(from, from + text.length), text);
  assert.deepEqual(sourceEdits(region, region.text).changes, []);
});

test('unclosed and mismatched fences are only editable as complete source blocks', () => {
  for (const raw of ['~~~js\nhello', '~~~~\nhi\n~~~', '~~~js\nhi\n```']) {
    const doc = Text.of(raw.split('\n'));
    assert.equal(sourceRegion(doc, 0, doc.length, true), null);
    const region = sourceRegion(doc, 0, doc.length, false);
    assert.equal(region.text, raw);
    assert.deepEqual(sourceEdits(region, raw + '!').changes, [{ from: doc.length, to: doc.length, insert: '!' }]);
  }
});

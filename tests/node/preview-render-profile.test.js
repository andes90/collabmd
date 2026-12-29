import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_RENDER_DEBOUNCE_MS,
  DIAGRAM_RENDER_DEBOUNCE_MS,
  LARGE_DOCUMENT_CHAR_THRESHOLD,
  getRenderProfile,
  isLargeMarkdownDocument,
} from '../../src/client/application/preview-render-profile.js';

test('opening a note skips the typing delay for prose and diagrams', () => {
  for (const source of ['# Hello', '![[sample.mmd]]', '![[sequence.puml]]']) {
    assert.deepEqual(getRenderProfile(source, { initialRender: true }), {
      debounceMs: 0,
      deferUntilIdle: false,
    });
  }
});

test('getRenderProfile debounces Mermaid and PlantUML previews', () => {
  assert.deepEqual(getRenderProfile('```mermaid\ngraph TD\nA-->B\n```'), {
    debounceMs: DIAGRAM_RENDER_DEBOUNCE_MS,
    deferUntilIdle: false,
  });
  assert.deepEqual(getRenderProfile('```plantuml\n@startuml\nAlice -> Bob\n@enduml\n```'), {
    debounceMs: DIAGRAM_RENDER_DEBOUNCE_MS,
    deferUntilIdle: false,
  });
});

test('getRenderProfile keeps the large-document idle policy for diagrams', () => {
  const source = [
    '```mermaid',
    'graph TD',
    'A-->B',
    'x'.repeat(LARGE_DOCUMENT_CHAR_THRESHOLD),
    '```',
  ].join('\n');

  assert.deepEqual(getRenderProfile(source, { initialRender: true }), {
    debounceMs: 0,
    deferUntilIdle: true,
  });
  assert.deepEqual(getRenderProfile(source), {
    debounceMs: 500,
    deferUntilIdle: true,
  });
});

test('diagram-heavy notes retain a longer typing delay even with little text', () => {
  const source = '![[diagram.mmd]]\n'.repeat(20);
  assert.equal(getRenderProfile(source).debounceMs, 300);
  assert.equal(getRenderProfile(source, { initialRender: true }).debounceMs, 0);
});

test('getRenderProfile debounces plain documents and instant embed-only documents', () => {
  assert.deepEqual(getRenderProfile('# Hello'), {
    debounceMs: DEFAULT_RENDER_DEBOUNCE_MS,
    deferUntilIdle: false,
  });
  assert.deepEqual(getRenderProfile('![[board.drawio]]'), {
    debounceMs: 0,
    deferUntilIdle: false,
  });
});

test('default view detects long text and shorter diagram-heavy Markdown', () => {
  assert.equal(isLargeMarkdownDocument('x'.repeat(LARGE_DOCUMENT_CHAR_THRESHOLD - 1)), false);
  assert.equal(isLargeMarkdownDocument('x'.repeat(LARGE_DOCUMENT_CHAR_THRESHOLD)), true);
  assert.equal(isLargeMarkdownDocument('x'.repeat(LARGE_DOCUMENT_CHAR_THRESHOLD + 1)), true);
  assert.equal(isLargeMarkdownDocument('![[diagram.mmd]]\n'.repeat(20)), true);
});

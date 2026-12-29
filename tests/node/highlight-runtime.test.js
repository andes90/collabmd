import test from 'node:test';
import assert from 'node:assert/strict';

import { codeLanguage } from '../../src/client/domain/code-languages.js';
import { FenceHighlighter, fenceStyle } from '../../src/client/domain/highlight-runtime.js';

test('only the requested grammar loads and unsupported or very large fences stay literal', async () => {
  const highlighter = new FenceHighlighter();
  const rust = codeLanguage('rust');
  const initial = rust.support;
  for (const label of ['', 'unknown-language', 'text']) {
    assert.equal(await highlighter.highlight('const x = 1;', label), null);
  }
  assert.equal(await highlighter.highlight('x'.repeat(20001), 'rust'), null);
  assert.equal(rust.support, initial);
  assert.match(await highlighter.highlight('fn main() {}', 'rust'), />fn<\/span>/u);
});

test('JavaScript aliases share the editor grammar, escape markup and use the requested theme', async () => {
  const highlighter = new FenceHighlighter();
  for (const language of ['ecmascript', 'node']) {
    const source = 'const x = "<img>";';
    const light = await highlighter.highlight(source, language);
    assert.match(light, /<span class="[^"]+">const<\/span>/u);
    assert.match(light, /&lt;img&gt;/u);
    assert.doesNotMatch(light, /<img>/u);
    assert.notEqual(light, await highlighter.highlight(source, language, 'dark'));
    assert.ok(fenceStyle('light').module.getRules().includes(light.match(/class="([^"]+)"/u)[1]));
  }
});

test('reuses a parsed fence across prose edits and changes in label casing', async (t) => {
  const { language } = await codeLanguage('python').load();
  const parser = t.mock.method(language.parser, 'parse');
  const highlighter = new FenceHighlighter();
  const source = 'print("cached preview fence")';
  for (const label of ['py', 'Python']) {
    assert.match(await highlighter.highlight(source, label), /<span/u);
    assert.equal(parser.mock.callCount(), 1);
  }
});

test('SQL dialect fences highlight keywords and preserve escaped operators', async () => {
  const highlighter = new FenceHighlighter();
  for (const language of ['cql', 'mariadb', 'mssql', 'mysql', 'plsql', 'sqlite']) {
    const html = await highlighter.highlight('SELECT id <=> 42 FROM users;', language);
    assert.match(html, />SELECT<\/span>/u);
    assert.match(html, /&lt;=&gt;/u);
  }
});

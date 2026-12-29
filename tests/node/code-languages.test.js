import assert from 'node:assert/strict';
import test from 'node:test';
import { languages } from '@codemirror/language-data';

import { codeLanguage } from '../../src/client/domain/code-languages.js';

test('each bundled language has a fence name and lookup alone loads no parsers', () => {
  for (const language of languages) {
    const support = language.support;
    assert.equal(codeLanguage(language.name.replaceAll(' ', '-')), language);
    assert.equal(language.support, support);
  }
});

test('fence labels match exact names, aliases and extensions without guessing', () => {
  for (const [label, name] of Object.entries({
    'C++': 'C++', cs: 'C#', golang: 'Go', KT: 'Kotlin', py: 'Python', rs: 'Rust', tsx: 'TSX',
    mssql: 'MS SQL', postgres: 'PostgreSQL', node: 'JavaScript', pwsh: 'PowerShell', sh: 'Shell',
    mmd: 'Mermaid', puml: 'PlantUML', dsl: 'Structurizr DSL',
  })) {
    assert.equal(codeLanguage(label)?.name, name);
  }
  for (const label of ['', 'text', 'plaintext', 'unknown-js', 'not-python']) {
    assert.equal(codeLanguage(label), null);
  }
});

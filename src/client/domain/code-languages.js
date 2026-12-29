import { languages } from '@codemirror/language-data';

import { mermaidLanguageDescription } from './mermaid-language.js';
import { plantUmlLanguageDescription } from './plantuml-language.js';
import { structurizrLanguageDescription } from './structurizr-language.js';

// LanguageDescription holds a lazy, memoized loader. Index only metadata,
// preferring exact names and aliases over ambiguous file extensions.
const descriptions = [...languages, mermaidLanguageDescription, plantUmlLanguageDescription, structurizrLanguageDescription];
const byName = new Map();
for (const description of descriptions) {
  for (const extension of description.extensions) {
    const key = extension.toLowerCase();
    if (!byName.has(key)) byName.set(key, description);
  }
}
for (const description of descriptions) {
  for (const alias of description.alias) byName.set(alias.replaceAll(' ', '-'), description);
}
for (const [alias, name] of Object.entries({
  docker: 'dockerfile', golang: 'go', mariadb: 'mariadb-sql', mssql: 'ms-sql',
  'node.js': 'javascript', nodejs: 'javascript', postgres: 'postgresql', pwsh: 'powershell',
  shellscript: 'shell', tsql: 'ms-sql',
})) {
  byName.set(alias, byName.get(name));
}

// The LaTeX description includes .text, which denotes plain text in fences.
byName.delete('text');

export function codeLanguage(name) {
  return byName.get(name.toLowerCase()) ?? null;
}

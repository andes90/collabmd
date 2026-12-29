import { defaultHighlightStyle } from '@codemirror/language';
import { oneDarkHighlightStyle } from '@codemirror/theme-one-dark';
import { highlightTree } from '@lezer/highlight';

import { codeLanguage } from './code-languages.js';
import { escapeHtml } from './vault-utils.js';

// Bound synchronous parsing and DOM expansion. Large fences still get
// CodeMirror's incremental highlighting when opened for editing.
const MAX_FENCE_CHARS = 20000;
const MAX_CACHE_CHARS = 500000;
const MAX_CACHE_ENTRIES = 200;

export function fenceStyle(theme) {
  return theme === 'dark' ? oneDarkHighlightStyle : defaultHighlightStyle;
}

export class FenceHighlighter {
  cache = new Map();
  cacheSize = 0;

  async highlight(source, label, theme = 'light') {
    const language = codeLanguage(label);
    if (!language || !source || source.length > MAX_FENCE_CHARS) return null;
    const key = `${theme}:${language.name}:${source}`;
    if (this.cache.has(key)) return this.cache.get(key);

    const support = language.support ?? await language.load();
    let html = '';
    let offset = 0;
    highlightTree(support.language.parser.parse(source), fenceStyle(theme), (from, to, classes) => {
      html += escapeHtml(source.slice(offset, from));
      html += `<span class="${classes}">${escapeHtml(source.slice(from, to))}</span>`;
      offset = to;
    });
    html += escapeHtml(source.slice(offset));

    if (this.cache.size >= MAX_CACHE_ENTRIES || this.cacheSize + html.length > MAX_CACHE_CHARS) {
      this.cache.clear();
      this.cacheSize = 0;
    }
    if (html.length <= MAX_CACHE_CHARS) {
      this.cache.set(key, html);
      this.cacheSize += html.length;
    }
    return html;
  }
}

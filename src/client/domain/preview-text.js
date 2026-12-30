import { markdownLanguage } from '@codemirror/lang-markdown';
import emojiDefinitions from 'markdown-it-emoji/lib/data/full.mjs';

import { normalizePreviewTypography, previewArrowPattern } from './preview-typography.js';

const inlineTags = new Map([
  ['StrongEmphasis', 'strong'], ['Emphasis', 'em'], ['Strikethrough', 'del'], ['InlineCode', 'code'],
]);

const parser = markdownLanguage.parser;
const listPrefix = /^(\s*)([-+*]|\d+[.)])([ \t]+|$)(?:\[([ xX])\](?: |$))?/u;

// Offsets in the preview count visible UTF-16 units. Each run records the
// corresponding source interval, including the spelling of atomic replacements.
export function projectInline(raw) {
  const runs = [];
  const marks = [];
  let text = '';
  function append(start, end, value = raw.slice(start, end), link = null) {
    if (!value) return;
    runs.push({ from: text.length, to: text.length + value.length, start, end, value, link });
    text += value;
  }
  function plain(start, end) {
    let cursor = start;
    for (const m of raw.slice(start, end).matchAll(previewArrowPattern)) {
      append(cursor, start + m.index);
      cursor = start + m.index + m[0].length;
      append(start + m.index, cursor, normalizePreviewTypography(m[0]));
    }
    append(cursor, end);
  }
  function visit(start, end, children) {
    let cursor = start;
    for (const node of children) {
      const name = parser.nodeSet.types[node.type].name;
      const tag = inlineTags.get(name);
      let { from, to } = node;
      if (name === 'Link' && raw[from - 1] === '[' && raw[to] === ']') {
        from--;
        to++;
      }
      if (from < cursor || to > end) continue;
      plain(cursor, from);
      const token = raw.slice(from, to);
      if (tag) {
        const left = node.children[0].to;
        const right = node.children.at(-1).from;
        const mark = { tag, from: text.length, start: from, left, right, end: to };
        marks.push(mark);
        if (tag === 'code') append(left, right);
        else visit(left, right, node.children.slice(1, -1));
        mark.to = text.length;
      } else if (name === 'Link') {
        const label = token.startsWith('[[') ? token.slice(2, -2).split('|').at(-1).trim()
          : token.slice(1, node.children[1].from - from);
        append(from, to, label, token);
      } else if (name === 'Emoji' && Object.hasOwn(emojiDefinitions, token.slice(1, -1))) {
        append(from, to, emojiDefinitions[token.slice(1, -1)]);
      } else if (name === 'HardBreak') {
        append(from, to, '\n');
      } else if (name === 'Escape') {
        append(from, to, token.slice(1));
      } else {
        append(from, to);
      }
      cursor = to;
    }
    plain(cursor, end);
  }
  visit(0, raw.length, parser.parseInline(raw, 0));
  return { raw, text, runs, marks };
}

export function previewRow(source, start, kind) {
  const marker = kind === 'li' ? listPrefix.exec(source) : null;
  const heading = /^h[1-6]$/u.test(kind);
  const quote = kind === 'quote';
  let prefix = marker?.[0] ?? '';
  if (heading) prefix = /^ {0,3}#{1,6}(?:[ \t]+|$)/u.exec(source)?.[0] ?? '';
  if (quote) prefix = /^ {0,3}>[ \t]?/u.exec(source)?.[0] ?? '';
  const suffix = heading ? /(?:[ \t]+#+[ \t]*|\n[ \t]*[=-]+[ \t]*)$/u.exec(source.slice(prefix.length))?.[0] ?? '' : '';
  const body = source.slice(prefix.length, source.length - suffix.length);
  return {
    start, end: start + source.length, from: start + prefix.length, to: start + source.length - suffix.length,
    prefix, suffix, marker, task: marker?.[4] ?? null, kind,
    inline: projectInline(quote ? body.replaceAll('\n> ', '\n') : body),
  };
}

const markNames = { strong: 'bold', em: 'italic', del: 'strike', code: 'code' };
const delimiters = { bold: '**', italic: '_', strike: '~~', code: '`' };

export function inlineContent(model, rendered = model.text) {
  const content = [];
  // projectInline visits outer marks before their children and emits runs in order.
  const active = [];
  let nextMark = 0;
  for (const run of model.runs) {
    while (active.at(-1)?.to < run.to) active.pop();
    while (model.marks[nextMark]?.from <= run.from) {
      const mark = model.marks[nextMark++];
      if (mark.to >= run.to) active.push(mark);
    }
    const raw = model.raw.slice(run.start, run.end);
    const marks = active.map((mark) => ({
      type: markNames[mark.tag], attrs: { delimiter: model.raw.slice(mark.start, mark.left) },
    }));
    if (run.value === '\n' && raw !== '\n') {
      content.push({ type: 'hardBreak', attrs: { raw }, marks });
    } else if (run.link || raw !== run.value) {
      content.push({ type: 'previewToken', attrs: { raw, label: run.value }, marks });
    } else {
      // Preserve the renderer's contextual smart quotes while retaining
      // each original ASCII delimiter as a single editable source character.
      let start = 0;
      for (const match of raw.matchAll(/[\n'"]/gu)) {
        const index = match.index;
        const label = match[0] === '\n' ? ' ' : rendered[run.from + index];
        if (match[0] !== '\n' && !/[‘’“”]/u.test(label)) continue;
        if (index > start) content.push({ type: 'text', text: raw.slice(start, index), marks });
        content.push({ type: 'previewToken', attrs: { raw: match[0], label }, marks });
        start = index + 1;
      }
      if (start < raw.length) content.push({ type: 'text', text: raw.slice(start), marks });
    }
  }
  return content;
}

// Keep both sides of a visible boundary. A selection of "bold" in **bold**
// starts after the opening pair and ends before the closing pair.
export function encodeInline(node) {
  let raw = '';
  let active = [];
  const spans = [];
  function transition(next) {
    let shared = 0;
    while (shared < active.length && active[shared] === next[shared]) shared++;
    for (let i = active.length - 1; i >= shared; i--) raw += active[i];
    raw += next.slice(shared).join('');
    active = next;
  }
  function append(value, offset, size, marks) {
    if (!size) return;
    transition(marks);
    if (node.type.name === 'previewCell' && value.includes('|') && size === value.length) {
      let start = raw.length;
      let index = 0;
      for (let i = 0; i < value.length; i++) {
        if (value[i] !== '|') continue;
        raw += value.slice(index, i);
        if (i > index) spans.push({ offset: offset + index, size: i - index, start, end: raw.length });
        spans.push({ offset: offset + i, size: 1, start: raw.length, end: raw.length + 2 });
        raw += '\\|';
        start = raw.length;
        index = i + 1;
      }
      raw += value.slice(index);
      if (index < size) spans.push({ offset: offset + index, size: size - index, start, end: raw.length });
      return;
    }
    const start = raw.length;
    raw += value;
    spans.push({ offset, size, start, end: raw.length });
  }
  node.forEach((child, offset, index) => {
    const marks = child.marks.map((mark) => mark.attrs.delimiter || delimiters[mark.type.name]);
    const value = child.isText ? child.text : child.attrs.raw;
    // Count the next line's marker in source offsets, but keep it out of
    // the editable text for both hard breaks and soft line wraps.
    if (node.type.name === 'quote' && !child.isText && value.endsWith('\n')) {
      append(value + '> ', offset, child.nodeSize, marks);
      return;
    }
    if (!child.isText || !marks.length || child.marks.some((mark) => mark.type.name === 'code')) {
      append(value, offset, child.nodeSize, marks);
      return;
    }
    // A selection can include adjacent spaces. Markdown emphasis delimiters
    // must sit against the text even while typing a space with bold active.
    const continues = (neighbor) => neighbor && child.marks.every((mark) => mark.isInSet(neighbor.marks));
    const left = continues(node.maybeChild(index - 1)) ? 0 : value.length - value.trimStart().length;
    const right = continues(node.maybeChild(index + 1)) ? value.length : Math.max(left, value.trimEnd().length);
    append(value.slice(0, left), offset, left, []);
    append(value.slice(left, right), offset + left, right - left, marks);
    append(value.slice(right), offset + right, value.length - right, []);
  });
  transition([]);
  return { raw, spans };
}

export function sourceOffset({ raw, spans }, index, bias = 1) {
  const span = spans.find((item) => index < item.offset + item.size || (bias < 0 && index === item.offset + item.size));
  if (!span) return raw.length;
  if (index === span.offset + span.size) return span.end;
  return span.start + index - span.offset;
}

export function editorOffset({ spans }, index) {
  const span = spans.find((item) => item.end >= index);
  if (!span) return spans.length ? spans.at(-1).offset + spans.at(-1).size : 0;
  return span.offset + Math.max(0, Math.min(span.size, index - span.start));
}

// A CodeMirror change touches only the differing substring, so Yjs anchors
// in the unchanged prefix and suffix of the same paragraph survive typing.
export function textChange(start, before, after) {
  if (before === after) return null;
  let left = 0;
  let right = 0;
  const limit = Math.min(before.length, after.length);
  while (left < limit && before[left] === after[left]) left++;
  while (right < limit - left && before.at(-1 - right) === after.at(-1 - right)) right++;
  if (left && /[\uD800-\uDBFF]/u.test(before[left - 1])) left--;
  if (right && /[\uDC00-\uDFFF]/u.test(before.at(-right))) right--;
  return { from: start + left, to: start + before.length - right, insert: after.slice(left, after.length - right) };
}

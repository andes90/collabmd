import { textChange } from './preview-text.js';

// A block range ends before its final line break. Keep the fence, info string
// and closing whitespace outside the editable code, including for empty fences.
export function sourceRegion(doc, start, end, fenced) {
  const raw = doc.sliceString(start, end);
  if (!fenced) return { start, end, raw, from: start, text: raw, language: 'markdown' };
  const first = doc.lineAt(start);
  const last = doc.lineAt(end);
  const open = /^( {0,3})(`{3,}|~{3,})(.*)$/u.exec(first.text);
  const close = /^( {0,3})(`{3,}|~{3,})[ \t]*$/u.exec(last.text);
  if (!open || !close || first.number === last.number || !close[2].startsWith(open[2])) return null;
  const from = first.to + 1;
  return {
    start, end, raw, from, open, close, closing: last.from,
    text: doc.sliceString(from, Math.max(from, last.from - 1)),
    language: open[3].trim().split(/\s/u)[0].toLowerCase(),
  };
}

export function sourceEdits(region, text) {
  const { from, open, close, closing } = region;
  const change = textChange(from, region.text, text);
  if (!change) return { changes: [], from };
  if (!open) return { changes: [change], from };
  if (closing === from) change.insert += '\n';

  // A pasted closing fence must remain literal code. Lengthen the outer pair
  // only when necessary, without changing the language or surrounding prose.
  let length = open[2].length;
  for (const match of text.matchAll(/^ {0,3}(`{3,}|~{3,})[ \t]*$/gmu)) {
    if (match[1][0] === open[2][0]) length = Math.max(length, match[1].length + 1);
  }
  const extra = length - open[2].length;
  const changes = [change];
  if (extra) {
    const marker = open[2][0];
    const at = region.start + open[1].length;
    changes.unshift({ from: at, insert: marker.repeat(extra) });
    if (close[2].length < length) changes.push({ from: closing + close[1].length, insert: marker.repeat(length - close[2].length) });
  }
  return { changes, from: from + extra };
}

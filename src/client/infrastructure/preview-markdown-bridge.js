import { Fragment } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';

import { editorOffset, encodeInline, inlineContent, previewRow, sourceOffset, textChange } from '../domain/preview-text.js';

function textBlocks(doc) {
  const blocks = [];
  let group = 0;
  // Carry the ancestry while walking. Resolving each block from the root
  // would scan all of its preceding siblings again.
  function visit(parent, start, depth, grandparent, parentIndex) {
    parent.forEach((node, offset, index) => {
      const pos = start + offset + 1;
      if (node.type.name === 'renderedBlock') group++;
      if (!node.isTextblock) {
        if (node.childCount) visit(node, pos, depth + 1, parent, index);
        return;
      }
      // Each cell has its own source range. The pipes and delimiter lines
      // between cells must never be reconstructed as paragraph separators.
      const cell = node.type.name === 'previewCell';
      if (cell) group++;
      const list = parent.type.name === 'listItem' && index === 0 ? grandparent : null;
      const kind = list ? 'li' : node.type.name === 'heading' ? 'h' + node.attrs.level
        : node.type.name === 'quote' ? 'quote' : 'p';
      const number = list?.type.name === 'orderedList' ? list.attrs.start + parentIndex : 0;
      const task = list ? parent.attrs.task : null;
      blocks.push({ node, pos, group, kind, number, task, depth });
      if (cell) group++;
    });
  }
  visit(doc, 0, 0);
  return blocks;
}

function listMarker(prefix) {
  return prefix.replace(/\[[ xX]\] ?$/u, '');
}

function markup(block, previous, preceding) {
  const { kind, number, depth, task } = block;
  if (kind === 'li') {
    const sameList = previous?.kind === 'li' && Boolean(number) === Boolean(previous.number);
    const original = sameList ? listMarker(previous.prefix) : null;
    const bullet = preceding?.kind === 'li' && preceding.depth === depth
      ? preceding.prefix.match(/[-+*]/u)?.[0] : null;
    const marker = number ? number + '. ' : (bullet ?? '-') + ' ';
    let prefix = original ?? ' '.repeat(depth - 2) + marker;
    if (original && depth !== previous.depth) prefix = ' '.repeat(depth - 2) + original.trimStart();
    if (task !== null) {
      const space = previous?.task != null && previous.prefix.endsWith(']') ? '' : ' ';
      prefix += '[' + task + ']' + space;
    }
    return { prefix, suffix: '' };
  }
  if (kind === previous?.kind && depth === previous.depth) return { prefix: previous.prefix, suffix: previous.suffix };
  if (kind === 'quote') return { prefix: '> ', suffix: '' };
  return { prefix: kind[0] === 'h' ? '#'.repeat(Number(kind[1])) + ' ' : '', suffix: '' };
}

function project(block, previous, start, gap, preceding) {
  const { node } = block;
  const same = previous?.node === node;
  const inline = same ? previous.inline : encodeInline(node);
  const { prefix: original, suffix } = markup(block, previous, preceding);
  let prefix = original;
  if (block.kind !== 'quote' && prefix && inline.raw && !/\s$/u.test(prefix)) prefix += ' ';
  const raw = same && previous.prefix === prefix && previous.suffix === suffix
    ? previous.raw : prefix + inline.raw + suffix;
  return { ...block, prefix, suffix, raw, inline, gap, start, end: start + raw.length, from: start + prefix.length };
}

function toSource(row, pos, bias) {
  const index = Math.max(0, Math.min(pos - row.pos, row.node.content.size));
  return row.from + sourceOffset(row.inline, index, bias);
}

export class PreviewMarkdownBridge {
  constructor(doc, source, initial) {
    const blocks = textBlocks(doc);
    this.rows = initial.map((row, index) => {
      const block = blocks[index];
      const previous = initial[index - 1];
      const gap = previous && blocks[index - 1].group === block.group ? source.sliceString(previous.end, row.start) : '';
      const inline = encodeInline(block.node);
      return { ...block, gap, start: row.start, end: row.end, from: row.from,
        prefix: row.prefix, suffix: row.suffix, raw: source.sliceString(row.start, row.end), inline };
    });
  }

  selection({ anchor, head }) {
    const at = (pos) => this.rows.find((row) => row.pos <= pos && pos <= row.pos + row.node.content.size);
    const a = at(anchor);
    const b = at(head);
    if (!a || !b || a.group !== b.group) return null;
    return { anchor: toSource(a, anchor, anchor > head ? -1 : 1), head: toSource(b, head, head > anchor ? -1 : 1) };
  }

  position(pos) {
    // Comment endpoints are looked up on every edit. Rows are in source order,
    // with gaps for separators and protected blocks.
    let lo = 0;
    let hi = this.rows.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (this.rows[mid].end < pos) lo = mid + 1;
      else hi = mid;
    }
    const row = this.rows[lo];
    return row && row.start <= pos ? row.pos + editorOffset(row.inline, pos - row.from) : null;
  }

  restore(tr, { anchor, head }) {
    const a = this.position(anchor);
    const b = this.position(head);
    if (a !== null && b !== null) tr.setSelection(TextSelection.create(tr.doc, a, b));
    return tr;
  }

  // The common typing path needs one inline serialization. Reuse unchanged
  // blocks without traversing the list tree or rebuilding source-line metadata.
  updateInline(doc, step) {
    const index = this.rows.findIndex((row) => row.pos <= step.from && step.to <= row.pos + row.node.content.size);
    if (index < 0 || step.structure || step.slice?.openStart || step.slice?.openEnd) return null;
    const old = this.rows[index];
    const node = doc.nodeAt(old.pos - 1);
    if (!node?.sameMarkup(old.node) || step.slice?.content.firstChild?.isBlock) return null;
    const next = project({ ...old, node }, old, old.start, old.gap);
    const sourceDelta = next.end - old.end;
    const positionDelta = node.nodeSize - old.node.nodeSize;
    const rows = this.rows.slice();
    rows[index] = next;
    if (positionDelta || sourceDelta) {
      for (let i = index + 1; i < rows.length; i++) {
        const row = rows[i];
        rows[i] = { ...row, pos: row.pos + positionDelta, start: row.start + sourceDelta,
          from: row.from + sourceDelta, end: row.end + sourceDelta };
      }
    }
    this.rows = rows;
    return [textChange(old.start, old.raw, next.raw)].filter(Boolean);
  }

  // Protected node views divide the document into independent source ranges.
  // Preserve the original separators, markers and spelling of unchanged rows.
  update(doc, transaction) {
    if (transaction?.doc === doc && transaction.steps.length === 1) {
      const changes = this.updateInline(doc, transaction.steps[0]);
      if (changes) return changes;
    }
    const oldGroups = Map.groupBy(this.rows, (row) => row.group);
    const groups = Map.groupBy(textBlocks(doc), (block) => block.group);
    if (groups.size !== oldGroups.size || [...groups.keys()].some((id) => !oldGroups.has(id))) return null;
    const changes = [];
    const rows = [];
    let delta = 0;
    for (const [group, blocks] of groups) {
      const old = oldGroups.get(group);
      const byNode = new Map(old.map((row) => [row.node, row]));
      const byId = new Map(old.filter((row) => row.node.attrs.sourceId).map((row) => [row.node.attrs.sourceId, row]));
      const next = [];
      const start = old[0].start;
      for (const [i, block] of blocks.entries()) {
        const previous = byNode.get(block.node) ?? byId.get(block.node.attrs.sourceId)
          ?? (blocks.length === old.length ? old[i] : null);
        if (previous) byId.delete(previous.node.attrs.sourceId);
        const continuing = block.kind === 'li' && next.at(-1)?.kind === 'li';
        const gap = i === 0 ? '' : previous?.kind === block.kind && previous.gap
          ? previous.gap : continuing ? '\n' : '\n\n';
        const offset = i === 0 ? start + delta : next.at(-1).end + gap.length;
        next.push(project(block, previous, offset, gap, next.at(-1)));
      }
      if (old.length === next.length) {
        for (const [i, row] of next.entries()) {
          const before = old[i];
          if (before.raw === row.raw && before.gap === row.gap) continue;
          changes.push(textChange(before.start - before.gap.length, before.gap + before.raw, row.gap + row.raw));
        }
      } else {
        const join = (items) => items.map((row) => row.gap + row.raw).join('');
        changes.push(textChange(start, join(old), join(next)));
      }
      delta = next.at(-1).end - old.at(-1).end;
      rows.push(...next);
    }
    this.rows = rows;
    return changes.filter(Boolean);
  }

  // Remote CodeMirror edits and Yjs undo arrive in source coordinates. Update
  // only the affected textblocks. A structural conflict needs a fresh render.
  receive(view, { changes, state }) {
    const affected = new Set();
    changes.iterChangedRanges((from, to) => {
      affected.add(this.rows.find((row) => row.start <= from && to <= row.end));
    });
    if (affected.has(undefined)) return false;
    const tr = view.state.tr;
    for (const row of this.rows) {
      const start = changes.mapPos(row.start, -1);
      const end = changes.mapPos(row.end, 1);
      if (affected.has(row)) {
        const raw = state.sliceDoc(start, end);
        const parsed = previewRow(raw, start, row.kind);
        if (/\n\n/u.test(raw) || parsed.suffix !== row.suffix) return false;
        if (row.kind === 'quote' && /\n(?!> )/u.test(raw)) return false;
        const pos = tr.mapping.map(row.pos);
        if (parsed.prefix !== row.prefix) {
          if (row.kind !== 'li' || listMarker(parsed.prefix) !== listMarker(row.prefix)) return false;
          tr.setNodeAttribute(tr.doc.resolve(pos).before(-1), 'task', parsed.task);
          row.prefix = parsed.prefix;
        }
        if (parsed.inline.raw !== row.inline.raw) {
          const content = Fragment.fromJSON(view.state.schema, inlineContent(parsed.inline));
          tr.replaceWith(pos, pos + row.node.content.size, content);
        }
        row.raw = raw;
      }
      row.start = start;
      row.end = end;
      row.from = start + row.prefix.length;
    }
    const blocks = textBlocks(tr.doc);
    for (const [i, row] of this.rows.entries()) {
      Object.assign(row, blocks[i]);
      if (affected.has(row)) row.inline = encodeInline(row.node);
    }
    view.dispatch(this.restore(tr, state.selection.main));
    return true;
  }
}

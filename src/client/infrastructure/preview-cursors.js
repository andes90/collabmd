import * as Y from 'yjs';

import { getUserAvatarTextColor, normalizeUserName } from '../domain/room.js';
import { previewRow } from '../domain/preview-text.js';
import { cellRanges } from './preview-table.js';

// Static previews have ordinary DOM text, including full labels for wiki links.
// Count only rendered text, never heading controls, list children or diagram SVGs.
function textPoint(element, offset) {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let last;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement.closest('button, svg, [hidden]')) continue;
    if (element.matches('li') && node.parentElement.closest('li') !== element) break;
    if (offset <= node.length) return { node, offset };
    last = node;
    offset -= node.length;
  }
  return last ? { node: last, offset: last.length } : { block: element };
}

function inlinePoint(element, row, pos) {
  const index = pos - row.from;
  const run = row.inline.runs.find((item) => index <= item.end);
  const offset = run ? run.from + Math.max(0, Math.min(run.value.length, index - run.start)) : row.inline.text.length;
  return textPoint(element, offset);
}

const mappedBlock = '[data-source-line][data-source-line-end]:not(code)';

// Source lines are ordered. Find the last (innermost) block starting at
// or before this line without scanning the whole document on each keystroke.
function blockAtLine(blocks, line) {
  let lo = 0;
  let hi = blocks.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (Number(blocks[mid].dataset.sourceLine) <= line) lo = mid + 1;
    else hi = mid;
  }
  let block = blocks[lo - 1];
  while (block && Number(block.dataset.sourceLineEnd) < line) block = block.parentElement?.closest(mappedBlock);
  return block;
}

function renderedPoint(blocks, doc, pos) {
  const line = doc.lineAt(pos);
  const block = blockAtLine(blocks, line.number);
  if (!block || block.closest('[hidden]')) return null;
  const start = Number(block.dataset.sourceLine);
  const end = Number(block.dataset.sourceLineEnd);
  if (!start || end > doc.lines) return null;
  if (block.matches('tr')) {
    const cells = cellRanges(line);
    const index = cells.findIndex((cell) => pos <= cell.start + cell.value.length);
    const cell = cells[index];
    if (!cell || !block.cells[index]) return { block };
    return inlinePoint(block.cells[index], previewRow(cell.value, cell.start, 'p'), pos);
  }
  const code = block.querySelector(':scope > code');
  if (block.matches('pre') && code && start < line.number && line.number < end) {
    return textPoint(code, pos - doc.line(start + 1).from);
  }
  if (!block.matches('p, h1, h2, h3, h4, h5, h6, li') || block.querySelector('.diagram-preview-shell, .katex, img, iframe')) {
    return { block };
  }
  const from = doc.line(start).from;
  const raw = doc.sliceString(from, doc.line(end).to);
  const task = block.querySelector(':scope > .task-list-label');
  const skip = block.closest('blockquote') ? /^(?: {0,3}>[ \t]?)+/u.exec(raw)?.[0].length ?? 0 : 0;
  return inlinePoint(task ?? block, previewRow(raw.slice(skip), from + skip, task ? 'li' : block.localName), pos);
}

function cursorPoint(getBlocks, doc, edit, pos, caret) {
  const mapped = edit?.bridge?.position(pos);
  if (mapped != null) {
    const view = edit.editor.view;
    const point = view.domAtPos(mapped);
    if (caret) point.rect = view.coordsAtPos(mapped);
    return point;
  }
  if (edit?.region) {
    const offset = pos - edit.region.from;
    if (offset >= 0 && offset <= edit.region.text.length) {
      const rect = edit.view.coordsAtPos(offset);
      return rect && { ...edit.view.domAtPos(offset), rect };
    }
  }
  return renderedPoint(getBlocks(), doc, pos);
}

function caretRect(point) {
  if (point.rect) return point.rect;
  if (point.block) {
    // A diagram has no text caret. Anchor presence to the rendered block.
    const box = point.block.getBoundingClientRect();
    return { left: box.left, top: box.top, bottom: box.top + Math.min(20, box.height) };
  }
  const range = document.createRange();
  range.setStart(point.node, point.offset);
  range.collapse(true);
  return range.getBoundingClientRect();
}

function textRange(start, end) {
  if (!start?.node || !end?.node) return null;
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
}

function drawCursor(layer, bounds, user, head, anchor, backward) {
  const caret = caretRect(head);
  if (caret.bottom <= caret.top) return;
  const group = document.createElement('div');
  if (/^#[a-f0-9]{6}$/iu.test(user.color)) {
    group.style.setProperty('--peer-color', user.color);
    group.style.setProperty('--peer-text', getUserAvatarTextColor(user.color));
  }
  const place = (rect, className) => {
    const mark = document.createElement('span');
    mark.className = className;
    mark.style.left = (rect.left - bounds.left) + 'px';
    mark.style.top = (rect.top - bounds.top) + 'px';
    mark.style.height = (rect.bottom - rect.top) + 'px';
    group.append(mark);
    return mark;
  };
  const range = backward ? textRange(head, anchor) : textRange(anchor, head);
  if (range) {
    for (const rect of range.getClientRects()) {
      if (rect.width) place(rect, 'preview-peer-selection').style.width = rect.width + 'px';
    }
  }
  const cursor = place(caret, 'preview-peer-caret');
  const name = document.createElement('span');
  name.className = 'preview-peer-name';
  name.textContent = normalizeUserName(user.name) ?? 'Anonymous';
  if (bounds.right - caret.left < 120) name.style.right = '0';
  cursor.append(name);
  layer.append(group);
}

export class PreviewCursors {
  constructor(content, session) {
    this.content = content;
    this.session = session;
    this.source = session.viewAdapter.editorContainer;
    this.awareness = session.awareness;
    this.layer = document.createElement('div');
    this.layer.className = 'preview-peer-layer';
    this.layer.setAttribute('aria-hidden', 'true');
    this.events = new AbortController();
    const { signal } = this.events;
    for (const type of ['focusin', 'pointerdown']) {
      for (const pane of [this.source, content.parentElement]) {
        pane.addEventListener(type, () => {
          this.inPreview = pane !== this.source;
          this.schedule();
        }, { signal });
      }
    }
    content.addEventListener('scroll', this.schedule, { capture: true, signal });
    content.addEventListener('focusout', this.schedule, { signal });
    this.resize = new ResizeObserver(this.schedule);
    this.resize.observe(content);
    this.resize.observe(this.source);
    this.awareness.on('change', this.schedule);
    this.schedule();
  }

  // y-codemirror only publishes when its own view has focus. Preview edits
  // already mirror the exact source selection, including selection direction.
  selectionChanged() {
    const { viewAdapter, ytext } = this.session;
    const state = viewAdapter.getState();
    if (viewAdapter.previewEdit && this.content.contains(document.activeElement)
      && this.awareness.getLocalState() && state.doc.length === ytext.length) {
      const selection = state.selection.main;
      const anchor = Y.createRelativePositionFromTypeIndex(ytext, selection.anchor);
      const head = Y.createRelativePositionFromTypeIndex(ytext, selection.head);
      const previous = this.awareness.getLocalState().cursor;
      if (!previous || !Y.compareRelativePositions(previous.anchor, anchor) || !Y.compareRelativePositions(previous.head, head)) {
        this.awareness.setLocalStateField('cursor', { anchor, head });
      }
    }
    this.schedule();
  }

  refresh() {
    this.blocks = null;
    this.ranges = null;
    this.schedule();
  }

  schedule = () => {
    if (this.frame != null) return;
    if (this.awareness.getStates().size < 2 && !this.layer.childElementCount) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.paint();
    });
  };

  pointMapper(host) {
    const { viewAdapter } = this.session;
    const doc = viewAdapter.getDoc();
    const edit = viewAdapter.previewEdit;
    // A fresh render invalidates the static index. Mounted editors can
    // temporarily replace some of those nodes, so only reuse it in read mode.
    let blocks;
    const getBlocks = () => edit ? (blocks ??= host.querySelectorAll(mappedBlock))
      : (this.blocks ??= host.querySelectorAll(mappedBlock));
    return (pos, caret = false) => doc && pos >= 0 && pos <= doc.length ? cursorPoint(getBlocks, doc, edit, pos, caret) : null;
  }

  range(anchor) {
    const { startIndex, endIndex } = anchor;
    const { viewAdapter } = this.session;
    // A live Range follows reflow. Reuse it only for the same rendered document
    // and offsets, never across editor transactions or renderer commits.
    const doc = viewAdapter.getDoc();
    const edit = viewAdapter.previewEdit;
    const projection = edit?.editor?.state.doc;
    const cache = edit?.region ? null : (this.ranges ??= new WeakMap());
    const hit = cache?.get(anchor);
    if (hit && hit.doc === doc && hit.projection === projection && hit.startIndex === startIndex && hit.endIndex === endIndex
      && !hit.range.collapsed && this.content.contains(hit.range.commonAncestorContainer)) return hit.range;
    const point = this.pointMapper(this.content);
    const range = textRange(point(startIndex), point(endIndex));
    if (range) cache?.set(anchor, { doc, projection, startIndex, endIndex, range });
    return range;
  }

  paint() {
    const host = this.content.querySelector('[data-preview-render-host], .tiptap[contenteditable="true"]');
    const visible = host && this.content.clientWidth && (this.inPreview || !this.source.clientWidth);
    if (!visible || this.awareness.getStates().size < 2) {
      this.source.classList.remove('preview-has-presence');
      this.layer.remove();
      this.layer.replaceChildren();
      this.blocks = null;
      return;
    }
    const point = this.pointMapper(host);
    const bounds = this.content.getBoundingClientRect();
    const fragment = document.createDocumentFragment();
    for (const [id, state] of this.awareness.getStates()) {
      if (id === this.awareness.clientID || !state.user || !state.cursor) continue;
      const cursor = this.session.getUserCursor(id);
      if (!cursor) continue;
      const { cursorAnchor, cursorHead } = cursor;
      const head = point(cursorHead, true);
      if (!head) continue;
      const anchor = cursorAnchor === cursorHead ? null : point(cursorAnchor);
      drawCursor(fragment, bounds, state.user, head, anchor, cursorAnchor > cursorHead);
    }
    this.source.classList.toggle('preview-has-presence', Boolean(fragment.childElementCount));
    this.layer.replaceChildren(fragment);
    if (this.layer.childElementCount && !this.layer.isConnected) this.content.append(this.layer);
    if (!this.layer.childElementCount) this.layer.remove();
  }

  destroy() {
    this.awareness.off('change', this.schedule);
    this.events.abort();
    this.resize.disconnect();
    cancelAnimationFrame(this.frame);
    this.source.classList.remove('preview-has-presence');
    this.layer.remove();
  }
}

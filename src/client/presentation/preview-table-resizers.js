import { hashString } from '../domain/preview-hash.js';

const MIN_WIDTH = 80;
const MAX_WIDTH = 4096;

function clampWidth(width) {
  return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(width)));
}

function createHandle(header, index, resize, commit) {
  const handle = document.createElement('span');
  handle.className = 'preview-column-resizer';
  handle.tabIndex = 0;
  handle.title = 'Drag or use arrow keys to resize. Double-click or press Enter to reset.';
  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-orientation', 'vertical');
  handle.setAttribute('aria-label', `Resize ${header.textContent.trim() || index + 1} column`);
  handle.setAttribute('aria-valuemin', MIN_WIDTH);
  handle.setAttribute('aria-valuemax', MAX_WIDTH);
  function updateValue() {
    handle.setAttribute('aria-valuenow', header.offsetWidth);
  }
  handle.addEventListener('focus', updateValue);

  let drag;
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || drag) return;
    event.preventDefault();
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, width: header.offsetWidth };
  });
  handle.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return;
    const delta = event.clientX - drag.x;
    if (!drag.moved && Math.abs(delta) < 3) return;
    drag.moved = true;
    resize(index, clampWidth(drag.width + delta));
  });
  handle.addEventListener('lostpointercapture', (event) => {
    if (drag?.id !== event.pointerId) return;
    if (drag.moved) {
      updateValue();
      commit();
    }
    drag = null;
  });

  function setWidth(width) {
    resize(index, width);
    updateValue();
    commit();
  }
  handle.addEventListener('dblclick', () => setWidth(null));
  handle.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      setWidth(null);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      setWidth(clampWidth(header.offsetWidth + (event.key === 'ArrowLeft' ? -16 : 16)));
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    handle.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
  header.append(handle);
}

function setupTable(table, headers, saved, save, onChange) {
  let dirty = false;
  const widths = headers.map((_, i) => Number.isFinite(saved[i]) ? clampWidth(saved[i]) : null);
  const wrapper = table.parentElement;
  let naturalWidths;
  let measuredWidth;
  let observer;

  function clearWidths() {
    table.classList.remove('preview-table-resized');
    table.style.width = '';
    headers.forEach((header) => { header.style.width = ''; });
    naturalWidths = null;
  }

  function refreshLayout() {
    if (!wrapper.clientWidth || wrapper.clientWidth === measuredWidth) return;
    clearWidths();
    applyWidths();
    onChange();
  }

  function applyWidths() {
    if (!widths.some(Number.isFinite)) {
      observer?.disconnect();
      observer = null;
      clearWidths();
      return;
    }
    if (!naturalWidths) {
      // Wait for collapsed sections to open and remeasure when the preview pane changes width.
      observer ??= new ResizeObserver(refreshLayout);
      observer.observe(wrapper);
      measuredWidth = wrapper.clientWidth;
      if (!measuredWidth) return;
      naturalWidths = headers.map((header) => header.getBoundingClientRect().width);
    }
    // Keep neighboring columns in place as the selected edge moves.
    let total = 0;
    headers.forEach((header, i) => {
      const width = widths[i] ?? naturalWidths[i];
      header.style.width = `${width}px`;
      total += width;
    });
    table.classList.add('preview-table-resized');
    table.style.width = `${total}px`;
  }

  function resize(index, width) {
    dirty = true;
    widths[index] = width;
    applyWidths();
  }
  function commit() {
    save(widths);
    dirty = false;
    onChange();
  }

  headers.forEach((header, i) => createHandle(header, i, resize, commit));
  if (widths.some(Number.isFinite)) applyWidths();
  return () => {
    observer?.disconnect();
    if (dirty) save(widths);
  };
}

export function attachTableResizers(root, { documentKey, preferences, onChange }) {
  const groups = new Map();
  let section = '';
  root.querySelectorAll('h1, h2, h3, h4, h5, h6, .table-wrapper > table').forEach((table) => {
    if (table.tagName !== 'TABLE') {
      section = table.id;
      return;
    }
    const headers = Array.from(table.tHead?.rows[0]?.cells ?? []);
    if (!headers.length) return;
    const signature = hashString(JSON.stringify([documentKey, section, headers.map((cell) => cell.textContent)]));
    if (!groups.has(signature)) groups.set(signature, []);
    groups.get(signature).push({ table, headers });
  });
  if (!groups.size) return;

  const saved = preferences.getTableWidths();
  const uniqueKeys = new Map();
  for (const key of saved.keys()) {
    if (key.startsWith('single:')) uniqueKeys.set(key.split(':')[1], key);
  }
  const detach = [];
  for (const [signature, tables] of groups) {
    const occurrences = new Map();
    const single = uniqueKeys.get(signature);
    // Once a second table appears, bind the old preference to its original row.
    if (single && tables.length > 1) {
      const original = single.slice('single:'.length);
      saved.set(original, saved.get(single));
      preferences.setTableWidths(original, saved.get(single), single);
    }
    for (const { table, headers } of tables) {
      const row = hashString(table.tBodies[0]?.rows[0]?.textContent);
      const occurrence = occurrences.get(row) ?? 0;
      occurrences.set(row, occurrence + 1);
      const repeatedKey = `${signature}:${row}:${occurrence}`;
      const unique = tables.length === 1 && !saved.has(repeatedKey);
      const key = unique ? `single:${repeatedKey}` : repeatedKey;
      const previous = unique ? single : key;
      const save = (widths) => preferences.setTableWidths(key, widths, previous);
      detach.push(setupTable(table, headers, saved.get(previous) ?? [], save, onChange));
    }
  }
  return () => detach.forEach((dispose) => dispose());
}

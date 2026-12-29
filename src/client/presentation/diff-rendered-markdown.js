// Rendered (prose) view for markdown diffs. When the diff detail carries the
// after-file snapshot (markdownAfterSource), the whole file is rebuilt with
// deletions/insertions woven back in at their hunk positions, so tables,
// fences, and context stay complete; otherwise each hunk is rebuilt on its
// own. Changed text is wrapped in invisible markers that markdown-it converts
// into red strikethrough <del> and green <ins> spans (word-level merging is
// opt-in per granularity). Code blocks are never diffed word-by-word; changed
// lines get a full-width tint. Changed mermaid fences additionally render the
// new diagram version above the diffed source.
import markdownIt from 'markdown-it';
import { extractYamlFrontmatter } from '../../domain/yaml-frontmatter.js';
import { escapeHtml } from '../domain/vault-utils.js';

const MARK = '\u2063';
const DEL_OPEN_MARKER = `${MARK}diff-del${MARK}`;
const DEL_CLOSE_MARKER = `${MARK}/diff-del${MARK}`;
const INS_OPEN_MARKER = `${MARK}diff-ins${MARK}`;
const INS_CLOSE_MARKER = `${MARK}/diff-ins${MARK}`;

const FENCE_LINE_RE = /^(?: {0,3}(?:`{3,}|~{3,}))/u;
const BLOCK_PREFIX_RE = /^(?: {0,3}#{1,6}\s+| {0,3}>+\s+| *(?:[-*+]|\d{1,9}[.)])[ \t]+)/u;
const TABLE_ROW_RE = /^ {0,3}\|/u;
const TABLE_SEPARATOR_RE = /^ {0,3}\|?[- :|]+\|?\s*$/u;
const TABLE_CELL_SPLIT_RE = /(?<!\\)\|/u;
const CODE_LINE_DEL_RE = new RegExp(`^${DEL_OPEN_MARKER}([\\s\\S]*)${DEL_CLOSE_MARKER}$`, 'u');
const CODE_LINE_INS_RE = new RegExp(`^${INS_OPEN_MARKER}([\\s\\S]*)${INS_CLOSE_MARKER}$`, 'u');
const WORD_TOKEN_LIMIT = 1200;
// Pairs that share less than about a third of their words are treated as
// unrelated: rendering them as two adjacent line-level lines reads better
// than one merged line dominated by a del/ins run.
const WORD_MERGE_MIN_RATIO = 1 / 3;
const DIAGRAM_FENCE_LANGS = new Set(['mermaid']);

function isTableSeparatorLine(content) {
  return TABLE_SEPARATOR_RE.test(content) && content.includes('|') && content.includes('-');
}

function wrapTableCells(content, openMarker, closeMarker) {
  // Split on unescaped pipes only: splitting on a literal '|\|' cell would
  // move the escape off the pipe, turning an escaped pipe into a real cell
  // boundary and shattering the header/separator column match.
  return content
    .split(TABLE_CELL_SPLIT_RE)
    .map((cell) => cell.replace(/^(\s*)(\S(?:[\s\S]*\S)?)(\s*)$/u, (_all, lead, text, trail) => (
      `${lead}${openMarker}${text}${closeMarker}${trail}`
    )))
    .join('|');
}

function wrapProseLine(content, openMarker, closeMarker) {
  if (content.trim() === '') {
    return content;
  }

  // Block prefix (blockquote/list marker) comes first: table and separator
  // detection must see the content the markdown parser sees after the
  // prefix is stripped, so quote/list tables keep their header+separator
  // adjacency intact instead of getting a marker in front of the pipe.
  const prefixMatch = BLOCK_PREFIX_RE.exec(content);
  const prefix = prefixMatch ? prefixMatch[0] : '';
  const body = content.slice(prefix.length);
  if (body.trim() === '') {
    return content;
  }

  if (isTableSeparatorLine(body)) {
    return content;
  }

  if (TABLE_ROW_RE.test(body)) {
    return `${prefix}${wrapTableCells(body, openMarker, closeMarker)}`;
  }

  return `${prefix}${openMarker}${body}${closeMarker}`;
}

function wrapChangedLine(content, openMarker, closeMarker, { inFence }) {
  if (inFence) {
    return content.trim() === '' ? content : `${openMarker}${content}${closeMarker}`;
  }
  return wrapProseLine(content, openMarker, closeMarker);
}

function hunkToEntries(hunk) {
  const entries = [];
  for (const line of hunk?.lines ?? []) {
    if (!line || line.type === 'note') {
      continue;
    }
    entries.push({
      content: String(line.content ?? ''),
      newLine: Number.isInteger(line.newLine) ? line.newLine : null,
      oldLine: Number.isInteger(line.oldLine) ? line.oldLine : null,
      type: line.type,
    });
  }
  return entries;
}

function hunkAnchor(hunk) {
  for (const line of hunk?.lines ?? []) {
    if (Number.isInteger(line?.newLine)) {
      return line.newLine;
    }
  }
  for (const line of hunk?.lines ?? []) {
    if (Number.isInteger(line?.oldLine)) {
      return line.oldLine;
    }
  }
  return Number.MAX_SAFE_INTEGER;
}

// Weave the hunk lines back into the full after-file so unchanged structure
// outside the hunk context (table headers, list containers, fence pairs) stays
// intact for the markdown renderer.
function buildMergedEntries(hunks, afterSource) {
  const afterLines = String(afterSource).split('\n');
  const frontmatter = extractYamlFrontmatter(afterSource);
  const frontmatterEnd = frontmatter ? frontmatter.endLine : 0;
  const sortedHunks = [...hunks].sort((left, right) => hunkAnchor(left) - hunkAnchor(right));
  const entries = [];
  let newCursor = 1;

  const pushGap = (upToLine) => {
    if (upToLine <= newCursor) {
      return;
    }
    for (let lineNo = newCursor; lineNo < upToLine; lineNo += 1) {
      entries.push({
        content: lineNo > frontmatterEnd ? (afterLines[lineNo - 1] ?? '') : '',
        newLine: lineNo,
        oldLine: null,
        type: 'context',
      });
    }
    newCursor = upToLine;
  };

  for (const hunk of sortedHunks) {
    const lines = hunkToEntries(hunk);
    if (lines.length === 0) {
      continue;
    }

    const anchor = lines.find((entry) => Number.isInteger(entry.newLine))?.newLine ?? null;
    if (anchor != null) {
      pushGap(anchor);
    }

    for (const entry of lines) {
      const lineNumber = Number.isInteger(entry.newLine) ? entry.newLine : entry.oldLine;
      if (frontmatterEnd && Number.isInteger(lineNumber) && lineNumber <= frontmatterEnd) {
        continue;
      }
      if ((entry.type === 'context' || entry.type === 'addition')
        && Number.isInteger(entry.newLine)
        && entry.newLine > newCursor) {
        pushGap(entry.newLine);
      }
      entries.push(entry);
      if (Number.isInteger(entry.newLine)) {
        newCursor = entry.newLine + 1;
      }
    }
  }

  pushGap(afterLines.length + 1);
  return entries;
}

function emitChangeBlock(lines, deletions, additions, wordLevel) {
  if (wordLevel && deletions.length > 0 && deletions.length === additions.length) {
    const mergedLines = [];
    let mergedAll = true;
    for (let pair = 0; pair < deletions.length; pair += 1) {
      const merged = mergeWordPair(deletions[pair].content, additions[pair].content);
      if (merged === null) {
        mergedAll = false;
        break;
      }
      mergedLines.push(merged);
    }
    if (mergedAll) {
      lines.push(...mergedLines);
      return;
    }
  }

  // Line-level fallback keeps git's own ordering (all deletions of the block,
  // then all additions): pairing del/ins lines one-by-one would interleave
  // old and new table rows and, when a column count changes, the struck
  // header/separator pair would sit where markdown needs the new pair, so the
  // table would not parse at all.
  for (const deletion of deletions) {
    lines.push(wrapProseLine(deletion.content, DEL_OPEN_MARKER, DEL_CLOSE_MARKER));
  }
  for (const addition of additions) {
    lines.push(wrapProseLine(addition.content, INS_OPEN_MARKER, INS_CLOSE_MARKER));
  }
}

function entriesToMarkdownSource(entries, wordLevel) {
  const lines = [];
  let fenceChar = '';

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    const content = entry.content;

    const fenceMatch = FENCE_LINE_RE.exec(content);
    if (fenceMatch) {
      const marker = fenceMatch[0];
      if (!fenceChar) {
        fenceChar = marker[0];
      } else if (marker[0] === fenceChar) {
        fenceChar = '';
      }
      lines.push(content);
      continue;
    }

    if (entry.type !== 'deletion' && entry.type !== 'addition') {
      lines.push(content);
      continue;
    }

    if (fenceChar) {
      // Inside code/diagram fences the tint stays line-level regardless of
      // granularity; code bytes are only ever marked as whole lines.
      lines.push(entry.type === 'deletion'
        ? wrapChangedLine(content, DEL_OPEN_MARKER, DEL_CLOSE_MARKER, { inFence: true })
        : wrapChangedLine(content, INS_OPEN_MARKER, INS_CLOSE_MARKER, { inFence: true }));
      continue;
    }

    // Git emits every deletion of a changed block before its additions; pair
    // them up the way the unified view does, then optionally merge each pair
    // into a single word-level line.
    const deletions = [];
    const additions = [];
    while (entries[index]?.type === 'deletion') {
      deletions.push(entries[index]);
      index += 1;
    }
    while (entries[index]?.type === 'addition') {
      additions.push(entries[index]);
      index += 1;
    }
    index -= 1;
    emitChangeBlock(lines, deletions, additions, wordLevel);
  }

  return lines.join('\n');
}

function blockPrefixOf(content) {
  const match = BLOCK_PREFIX_RE.exec(content);
  return match ? match[0] : '';
}

function wordDiffTokens(leftTokens, rightTokens) {
  // Trim common tokens first so the LCS only sees the edited middle.
  let head = 0;
  while (head < leftTokens.length && head < rightTokens.length && leftTokens[head] === rightTokens[head]) {
    head += 1;
  }
  let tail = 0;
  while (
    tail < leftTokens.length - head
    && tail < rightTokens.length - head
    && leftTokens[leftTokens.length - 1 - tail] === rightTokens[rightTokens.length - 1 - tail]
  ) {
    tail += 1;
  }

  const leftCore = leftTokens.slice(head, leftTokens.length - tail);
  const rightCore = rightTokens.slice(head, rightTokens.length - tail);
  const ops = [];
  for (let index = 0; index < head; index += 1) {
    ops.push({ op: 'eq', text: leftTokens[index] });
  }

  const table = [];
  for (let index = 0; index <= leftCore.length; index += 1) {
    table.push(new Uint32Array(rightCore.length + 1));
  }
  for (let i = leftCore.length - 1; i >= 0; i -= 1) {
    for (let j = rightCore.length - 1; j >= 0; j -= 1) {
      table[i][j] = leftCore[i] === rightCore[j]
        ? table[i + 1][j + 1] + 1
        : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }

  let i = 0;
  let j = 0;
  while (i < leftCore.length && j < rightCore.length) {
    if (leftCore[i] === rightCore[j]) {
      ops.push({ op: 'eq', text: leftCore[i] });
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      ops.push({ op: 'del', text: leftCore[i] });
      i += 1;
    } else {
      ops.push({ op: 'ins', text: rightCore[j] });
      j += 1;
    }
  }
  while (i < leftCore.length) {
    ops.push({ op: 'del', text: leftCore[i] });
    i += 1;
  }
  while (j < rightCore.length) {
    ops.push({ op: 'ins', text: rightCore[j] });
    j += 1;
  }
  for (let index = rightTokens.length - tail; index < rightTokens.length; index += 1) {
    ops.push({ op: 'eq', text: rightTokens[index] });
  }
  return ops;
}

function splitEdgeSpacing(text) {
  const match = /^(\s*)([\s\S]*?)(\s*)$/u.exec(text);
  return { lead: match[1], core: match[2], trail: match[3] };
}

// A maximal run of consecutive edits is one change region: the LCS can
// interleave its del and ins tokens word-by-word, which is hard to read, so
// a region renders as everything struck out first, then everything added.
// Regions separated only by whitespace are one visual edit and stay merged;
// spacing at the region edges moves outside the marks unchanged.
function renderWordDiffRuns(ops) {
  let html = '';
  let eqBuffer = '';
  let delRun = '';
  let insRun = '';

  const flush = () => {
    if (delRun === '' && insRun === '') {
      return;
    }
    const del = splitEdgeSpacing(delRun);
    const ins = splitEdgeSpacing(insRun);
    html += del.lead && ins.lead ? ' ' : del.lead + ins.lead;
    if (del.core !== '') {
      html += `${DEL_OPEN_MARKER}${del.core}${DEL_CLOSE_MARKER}`;
    }
    if (ins.core !== '') {
      // A digit directly after a struck digit reads as one longer number
      // (~~3~~5 looks like "35"), so digit-only edits keep a visible gap.
      if (del.core !== '' && /\d$/u.test(del.core) && /^\d/u.test(ins.core)) {
        html += ' ';
      }
      html += `${INS_OPEN_MARKER}${ins.core}${INS_CLOSE_MARKER}`;
    }
    html += del.trail && ins.trail ? ' ' : del.trail + ins.trail;
    delRun = '';
    insRun = '';
  };

  for (const op of ops) {
    if (op.op === 'eq') {
      if (delRun === '' && insRun === '') {
        eqBuffer += op.text;
      } else if (op.text.trim() === '') {
        // Whitespace between two adjacent edits keeps the region open.
        delRun += op.text;
        insRun += op.text;
      } else {
        flush();
        eqBuffer += op.text;
      }
      continue;
    }
    if (delRun === '' && insRun === '') {
      html += eqBuffer;
      eqBuffer = '';
    }
    if (op.op === 'del') {
      delRun += op.text;
    } else {
      insRun += op.text;
    }
  }
  flush();
  html += eqBuffer;
  return html;
}

function mergeWordPair(leftContent, rightContent) {
  const left = String(leftContent ?? '');
  const right = String(rightContent ?? '');

  const prefix = blockPrefixOf(left);
  if (prefix !== blockPrefixOf(right)) {
    return null;
  }
  if (isTableSeparatorLine(left) || isTableSeparatorLine(right)) {
    return null;
  }

  const leftBody = left.slice(prefix.length);
  const rightBody = right.slice(prefix.length);
  if (leftBody.trim() === '' || rightBody.trim() === '') {
    return null;
  }

  // Keep table rows aligned: only merge rows whose cell (pipe) count matches,
  // so a column insertion falls back to line-level marks instead.
  if ((leftBody.match(/\|/g) ?? []).length !== (rightBody.match(/\|/g) ?? []).length) {
    return null;
  }

  const leftTokens = leftBody.split(/(\s+|\d+)/u);
  const rightTokens = rightBody.split(/(\s+|\d+)/u);
  if (leftTokens.length > WORD_TOKEN_LIMIT || rightTokens.length > WORD_TOKEN_LIMIT) {
    return null;
  }

  // Table rows diff cell by cell: a word-level run that contains a pipe would
  // make the markdown table parser split cells inside the del/ins markup and
  // shatter the table, so marker runs never cross a cell boundary.
  if (TABLE_ROW_RE.test(leftBody) && TABLE_ROW_RE.test(rightBody)) {
    const merged = mergeTableCellPair(leftBody, rightBody);
    // Keep the block prefix (blockquote/list marker): a merged row that loses
    // its '>' leaves the markdown table header outside the quote and the
    // table stops parsing.
    return merged === null ? null : `${prefix}${merged}`;
  }

  const ops = wordDiffTokens(leftTokens, rightTokens);
  const countWords = (tokens) => tokens.reduce((count, token) => count + (token.trim() === '' ? 0 : 1), 0);
  const sharedWords = ops.reduce((count, op) => count + (op.op === 'eq' && op.text.trim() !== '' ? 1 : 0), 0);
  const sideWords = Math.max(countWords(leftTokens), countWords(rightTokens));
  if (sideWords > 0 && sharedWords < sideWords * WORD_MERGE_MIN_RATIO) {
    return null;
  }

  return `${prefix}${renderWordDiffRuns(ops)}`;
}

function mergeTableCellPair(leftBody, rightBody) {
  const leftCells = leftBody.split(TABLE_CELL_SPLIT_RE);
  const rightCells = rightBody.split(TABLE_CELL_SPLIT_RE);
  if (leftCells.length !== rightCells.length) {
    return null;
  }

  const cellOps = [];
  // Identical cell separators are shared structure; count them like the
  // whole-line tokeniser did so a single changed cell still merges.
  let sharedWords = leftCells.length - 1;
  let leftWords = leftCells.length - 1;
  let rightWords = rightCells.length - 1;
  for (let cell = 0; cell < leftCells.length; cell += 1) {
    const leftTokens = leftCells[cell].split(/(\s+|\d+)/u);
    const rightTokens = rightCells[cell].split(/(\s+|\d+)/u);
    const ops = wordDiffTokens(leftTokens, rightTokens);
    sharedWords += ops.reduce((count, op) => count + (op.op === 'eq' && op.text.trim() !== '' ? 1 : 0), 0);
    leftWords += leftTokens.reduce((count, token) => count + (token.trim() === '' ? 0 : 1), 0);
    rightWords += rightTokens.reduce((count, token) => count + (token.trim() === '' ? 0 : 1), 0);
    cellOps.push(ops);
  }

  const sideWords = Math.max(leftWords, rightWords);
  if (sideWords > 0 && sharedWords < sideWords * WORD_MERGE_MIN_RATIO) {
    return null;
  }

  return cellOps.map((ops) => renderWordDiffRuns(ops)).join('|');
}

function renderCodeDiffHtml(rawContent, language) {
  const info = String(language ?? '').trim().split(/\s+/u)[0];
  const infoAttr = info ? ` class="language-${escapeHtml(info)}"` : '';
  const body = String(rawContent ?? '')
    .replace(/\n$/u, '')
    .split('\n')
    .map((line) => {
      const delMatch = CODE_LINE_DEL_RE.exec(line);
      if (delMatch) {
        return `<span class="diff-render-del">${escapeHtml(delMatch[1])}</span>`;
      }
      const insMatch = CODE_LINE_INS_RE.exec(line);
      if (insMatch) {
        return `<span class="diff-render-add">${escapeHtml(insMatch[1])}</span>`;
      }
      return escapeHtml(line);
    })
    .join('\n');

  return `<pre><code${infoAttr}>${body}\n</code></pre>`;
}

// Diagram fences always render the diagram itself (hydrated by the diff view
// controller from the hidden <pre> carrying the after-version source with the
// markers stripped off); changed diagrams also show the tinted diff source
// underneath.
function renderDiagramFenceHtml(rawContent, language) {
  const rawLines = String(rawContent ?? '').replace(/\n$/u, '').split('\n');
  const changed = rawLines.some((line) => CODE_LINE_DEL_RE.test(line) || CODE_LINE_INS_RE.test(line));

  const afterLines = [];
  for (const line of rawLines) {
    if (CODE_LINE_DEL_RE.test(line)) {
      continue;
    }
    const insMatch = CODE_LINE_INS_RE.exec(line);
    afterLines.push(insMatch ? insMatch[1] : line);
  }
  const afterSource = afterLines.join('\n');
  if (afterSource.trim() === '') {
    // Fully deleted diagram: nothing to render, show the struck source.
    return renderCodeDiffHtml(rawContent, language);
  }

  const placeholder = `
    <div class="diff-diagram-preview" data-diff-diagram="${escapeHtml(language)}">
      <span class="diff-diagram-status">Rendering diagram…</span>
      <pre class="diff-diagram-source" hidden>${escapeHtml(afterSource)}</pre>
    </div>
  `;
  return placeholder + (changed ? renderCodeDiffHtml(rawContent, language) : '');
}

function createDiffMarkdownRenderer({ breaks = false } = {}) {
  const markdown = markdownIt({
    breaks,
    html: false,
    linkify: false,
    typographer: false,
  });

  const markerRules = [
    [DEL_OPEN_MARKER, 'diff_render_del_open', 'del', 1, 'diff-render-del'],
    [DEL_CLOSE_MARKER, 'diff_render_del_close', 'del', -1, ''],
    [INS_OPEN_MARKER, 'diff_render_ins_open', 'ins', 1, 'diff-render-add'],
    [INS_CLOSE_MARKER, 'diff_render_ins_close', 'ins', -1, ''],
  ];

  for (const [marker, ruleName, tag, nesting, className] of markerRules) {
    markdown.inline.ruler.before('text', ruleName, (state, silent) => {
      if (silent || !state.src.startsWith(marker, state.pos)) {
        return false;
      }
      const token = state.push(ruleName, tag, nesting);
      if (className) {
        token.attrSet('class', className);
      }
      token.markup = marker;
      state.pos += marker.length;
      return true;
    });
  }

  // The stock text rule scans to the next terminator character in one jump and
  // would swallow markers mid-run. Cap its scan at the next marker boundary so
  // the marker rules above always get a chance to fire.
  const textRule = markdown.inline.ruler.__rules__.find((rule) => rule.name === 'text'); // markdown-it exposes registered rules only via __rules__
  const originalTextRule = textRule?.fn;
  if (originalTextRule) {
    markdown.inline.ruler.at('text', (state, silent) => {
      const markerIndex = state.src.indexOf(MARK, state.pos + 1);
      if (markerIndex === -1 || markerIndex >= state.posMax) {
        return originalTextRule(state, silent);
      }
      const scanMax = state.posMax;
      state.posMax = markerIndex;
      const matched = originalTextRule(state, silent);
      state.posMax = scanMax;
      return matched;
    });
  }

  // Code and diagram blocks keep their bytes verbatim; changed lines only get
  // a full-width tint via the marker pairs the source builder injected.
  markdown.renderer.rules.fence = (tokens, index) => {
    const info = String(tokens[index].info ?? '').trim().split(/\s+/u)[0].toLowerCase();
    if (DIAGRAM_FENCE_LANGS.has(info)) {
      return renderDiagramFenceHtml(tokens[index].content, info);
    }
    return renderCodeDiffHtml(tokens[index].content, tokens[index].info);
  };
  markdown.renderer.rules.code_block = (tokens, index) => renderCodeDiffHtml(tokens[index].content, '');

  const fallbackTableOpen = markdown.renderer.rules.table_open;
  const fallbackTableClose = markdown.renderer.rules.table_close;
  markdown.renderer.rules.table_open = (tokens, index, options, env, self) => (
    '<div class="diff-rendered-table">'
    + (fallbackTableOpen?.(tokens, index, options, env, self) ?? self.renderToken(tokens, index, options))
  );
  markdown.renderer.rules.table_close = (tokens, index, options, env, self) => (
    `${fallbackTableClose?.(tokens, index, options, env, self) ?? self.renderToken(tokens, index, options)}</div>`
  );

  return markdown;
}

const diffMarkdownRenderer = createDiffMarkdownRenderer();
// Plain-text diffs keep every source line on its own visual line.
const plainTextDiffRenderer = createDiffMarkdownRenderer({ breaks: true });

function renderHunkSource(source, textMode = false) {
  try {
    return (textMode ? plainTextDiffRenderer : diffMarkdownRenderer).render(source);
  } catch {
    return `<pre><code>${escapeHtml(source)}\n</code></pre>`;
  }
}

function renderHunkSection(source, header = '', textMode = false) {
  return `
    <div class="diff-rendered-hunk">
      ${header ? `<div class="diff-hunk-header">${escapeHtml(header)}</div>` : ''}
      <div class="diff-rendered-body">${renderHunkSource(source, textMode)}</div>
    </div>
  `;
}

export function renderMarkdownDiffHtml(detail = {}, { granularity = 'line', textMode = false } = {}) {
  const hunks = Array.isArray(detail?.hunks) ? detail.hunks : [];
  if (hunks.length === 0) {
    return '<div class="diff-empty-state">No textual changes to render.</div>';
  }

  const wordLevel = granularity === 'word';
  const afterSource = typeof detail?.markdownAfterSource === 'string' ? detail.markdownAfterSource : null;

  // Whole-file rendering keeps tables, lists, and fences intact even when the
  // hunk context is too small to show their header row or fence pair.
  if (afterSource !== null && afterSource !== '') {
    const source = entriesToMarkdownSource(buildMergedEntries(hunks, afterSource), wordLevel);
    return renderHunkSection(source, '', textMode);
  }

  return hunks
    .map((hunk) => {
      const source = entriesToMarkdownSource(hunkToEntries(hunk), wordLevel);
      const header = String(hunk?.header ?? '').trim();
      return renderHunkSection(source, header, textMode);
    })
    .join('');
}

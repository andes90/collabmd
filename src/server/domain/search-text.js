import { getVaultFileKind } from '../../domain/file-kind.js';
import { literalPattern } from '../../domain/search-keywords.js';
import { isWholeWordMatch } from '../../domain/literal-text-search.js';

export const DEFAULT_MAX_FILES = 50;
export const DEFAULT_MAX_SNIPPETS_PER_FILE = 5;
const SNIPPET_CONTEXT_CHARS = 90;

export function createEmptySearchResult({
  backend = 'ripgrep',
  query = '',
  searchAvailable = true,
  truncated = false,
} = {}) {
  return {
    backend,
    files: [],
    matchCount: 0,
    ok: true,
    query,
    search: {
      available: searchAvailable,
      backend,
    },
    truncated,
  };
}

function byteOffsetToStringIndex(value = '', byteOffset = 0) {
  const normalizedOffset = Math.max(0, Number(byteOffset) || 0);
  if (normalizedOffset === 0) {
    return 0;
  }

  const buffer = Buffer.from(String(value ?? ''), 'utf8');
  let end = Math.min(normalizedOffset, buffer.length);
  while (end > 0 && end < buffer.length && (buffer[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  return buffer.subarray(0, end).toString('utf8').length;
}

function createSnippet(lineText = '', matchStart = 0, matchEnd = matchStart) {
  const normalizedLine = String(lineText ?? '').replace(/\r?\n$/u, '');
  const safeStart = Math.min(Math.max(Math.round(matchStart), 0), normalizedLine.length);
  const safeEnd = Math.min(Math.max(Math.round(matchEnd), safeStart), normalizedLine.length);
  const snippetStart = Math.max(0, safeStart - SNIPPET_CONTEXT_CHARS);
  const snippetEnd = Math.min(normalizedLine.length, safeEnd + SNIPPET_CONTEXT_CHARS);
  const prefix = snippetStart > 0 ? '...' : '';
  const suffix = snippetEnd < normalizedLine.length ? '...' : '';
  const text = `${prefix}${normalizedLine.slice(snippetStart, snippetEnd)}${suffix}`;
  const prefixLength = prefix.length;

  return {
    matchEnd: prefixLength + (safeEnd - snippetStart),
    matchStart: prefixLength + (safeStart - snippetStart),
    text,
  };
}

// Advance the leftmost match until the window cannot shrink any further.
function closestHits(text, hits) {
  let best;
  while (true) {
    let first = hits[0];
    let last = first.match.index;
    for (const hit of hits) {
      if (hit.match.index < first.match.index) first = hit;
      last = Math.max(last, hit.match.index);
    }
    const start = first.match.index;
    const span = last - start;
    if (!best || span < best.span) best = { start, end: start + first.match[0].length, span };
    if (!span) break;
    first.match = first.pattern.exec(text);
    if (!first.match) break;
  }
  return best;
}

function matchKeywordLines(file, lines, { caseSensitive, query, words, maxSnippetsPerFile }) {
  const patterns = words.map((word) => literalPattern(word, caseSensitive));
  const missing = new Set(patterns.filter((pattern) => !pattern.test(file)));
  const phrase = literalPattern(query, caseSensitive);
  const snippets = [];
  let matchCount = 0;
  for (const { text, line } of lines) {
    phrase.lastIndex = 0;
    const exact = phrase.exec(text);
    let best;
    let score;
    if (exact) {
      missing.clear();
      best = { start: exact.index, end: exact.index + exact[0].length };
      score = words.length + 1;
    } else {
      const hits = [];
      for (const pattern of patterns) {
        pattern.lastIndex = 0;
        const match = pattern.exec(text);
        if (!match) continue;
        missing.delete(pattern);
        hits.push({ pattern, match });
      }
      if (!hits.length) continue;
      best = closestHits(text, hits);
      score = hits.length + 1 / (2 + best.span);
    }
    matchCount++;
    if (snippets.length === maxSnippetsPerFile && snippets.at(-1).score >= score) continue;
    const snippet = createSnippet(text, best.start, best.end);
    // Detach the short excerpt from the file before retaining it.
    snippet.text = Buffer.from(snippet.text, 'utf16le').toString('utf16le');
    snippets.push({ ...snippet, column: best.start + 1, line, score });
    snippets.sort((a, b) => b.score - a.score);
    if (snippets.length > maxSnippetsPerFile) snippets.pop();
  }
  if (missing.size || !snippets.length) return null;
  return { matchCount, snippets, truncated: matchCount > snippets.length };
}

function* fileLines(content) {
  let line = 1;
  for (const [text] of content.matchAll(/[^\n]+|\n/gu)) {
    if (text === '\n') line++;
    else yield { text, line };
  }
}

export function matchKeywordFile(file, content, options) {
  const group = matchKeywordLines(file, fileLines(content), options);
  return group && { file, kind: getVaultFileKind(file), ...group };
}

function readMatchLine({ lines, line_number: number, submatches, column }, query) {
  const start = Math.max((Number(column) || 1) - 1, 0);
  return {
    lineText: String(lines?.text ?? ''),
    lineNumber: Number(number) || 1,
    submatches: submatches?.length ? submatches : [{ start, end: start + query.length }],
  };
}

function* ripgrepMatches(stdout) {
  const lines = String(stdout ?? '').split(/\r?\n/u);
  for (const line of lines) {
    if (!line.trim()) {
      continue;
    }

    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }

    if (event?.type !== 'match') {
      continue;
    }

    yield event.data;
  }
}

export function parseRipgrepJson(stdout, {
  excludedPaths = [],
  kinds = [],
  maxFiles = DEFAULT_MAX_FILES,
  maxSnippetsPerFile = DEFAULT_MAX_SNIPPETS_PER_FILE,
  prefix = '',
  query = '',
} = {}) {
  const excluded = new Set(excludedPaths);
  const kindFilter = new Set(Array.isArray(kinds) ? kinds : []);
  const files = [];
  const filesByPath = new Map();
  let matchCount = 0;
  let truncated = false;

  for (const data of ripgrepMatches(stdout)) {
    const filePath = String(data?.path?.text ?? '').replace(/^\.\//u, '');
    const kind = getVaultFileKind(filePath) ?? 'text';
    if (
      !filePath
      || excluded.has(filePath)
      || (prefix && filePath !== prefix && !filePath.startsWith(`${prefix}/`))
      || (kindFilter.size > 0 && !kindFilter.has(kind))
    ) {
      continue;
    }

    let fileGroup = filesByPath.get(filePath);
    if (!fileGroup) {
      if (files.length >= maxFiles) {
        truncated = true;
        continue;
      }

      fileGroup = {
        file: filePath,
        kind,
        matchCount: 0,
        snippets: [],
        truncated: false,
      };
      filesByPath.set(filePath, fileGroup);
      files.push(fileGroup);
    }

    const { lineText, lineNumber, submatches } = readMatchLine(data, query);
    for (const submatch of submatches) {
      fileGroup.matchCount += 1;
      matchCount += 1;

      if (fileGroup.snippets.length >= maxSnippetsPerFile) {
        fileGroup.truncated = true;
        truncated = true;
        continue;
      }

      const matchStart = byteOffsetToStringIndex(lineText, submatch.start);
      const matchEnd = byteOffsetToStringIndex(lineText, submatch.end);
      const snippet = createSnippet(lineText, matchStart, matchEnd);
      fileGroup.snippets.push({
        column: matchStart + 1,
        line: lineNumber,
        matchEnd: snippet.matchEnd,
        matchStart: snippet.matchStart,
        text: snippet.text,
      });
    }
  }

  return {
    ...createEmptySearchResult({ query, truncated }),
    files,
    matchCount,
    truncated,
  };
}

function* visibleLabels(scene) {
  for (const element of Array.isArray(scene?.elements) ? scene.elements : []) {
    if (element?.isDeleted || element?.type !== 'text' || typeof element.text !== 'string') continue;
    yield { text: element.text, line: 1 };
  }
}

export function searchExcalidrawSceneText(scene, {
  caseSensitive = false, file = '', query, maxSnippetsPerFile = 5, wholeWord = false, words = [],
}) {
  const labels = visibleLabels(scene);
  if (words.length > 1) {
    return matchKeywordLines(file, labels, { caseSensitive, query, words, maxSnippetsPerFile })
      ?? { matchCount: 0, snippets: [], truncated: false };
  }
  const pattern = literalPattern(query, caseSensitive);
  const snippets = [];
  let matchCount = 0;
  for (const { text, line } of labels) {
    for (const match of text.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      if (wholeWord && !isWholeWordMatch(text, start, end)) continue;
      matchCount++;
      if (snippets.length < maxSnippetsPerFile) {
        snippets.push({ ...createSnippet(text, start, end), column: start + 1, line });
      }
    }
  }
  return { matchCount, snippets, truncated: matchCount > snippets.length };
}

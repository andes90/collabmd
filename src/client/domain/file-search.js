import { keywordMatch } from '../../domain/search-keywords.js';
import { stripVaultFileExtension } from '../../domain/file-kind.js';

function createRangeIndices(start, length) {
  const indices = [];
  for (let i = 0; i < length; i++) indices.push(start + i);
  return indices;
}

// Keep only the visible matches, inserting after ties to preserve file order.
export function insertRankedMatch(matches, candidate, compare, limit) {
  if (matches.length === limit && compare(candidate, matches[limit - 1]) >= 0) return;
  const index = matches.findIndex((current) => compare(candidate, current) < 0);
  matches.splice(index === -1 ? matches.length : index, 0, candidate);
  if (matches.length > limit) matches.pop();
}

export function findFuzzyMatch(text, query) {
  const indices = [];
  let queryIndex = 0;
  let score = 0;
  let consecutiveBonus = 0;

  for (let index = 0; index < text.length && queryIndex < query.length; index += 1) {
    if (/\s/u.test(query[queryIndex]) && /[\s/\\_-]/u.test(text[index])) {
      queryIndex += 1;
      consecutiveBonus = 0;
      continue;
    }

    if (text[index] !== query[queryIndex]) {
      if (queryIndex > 0) score -= 0.25;
      consecutiveBonus = 0;
      continue;
    }

    queryIndex += 1;
    indices.push(index);
    consecutiveBonus += 1;
    score += consecutiveBonus;

    if (index === 0 || /[/\-_ ]/u.test(text[index - 1])) score += 5;
  }

  return queryIndex === query.length && score > 0 ? { indices, score } : null;
}

export function createFileSearchEntry(filePath) {
  const displayName = stripVaultFileExtension(filePath);
  const fileName = displayName.split('/').pop() || displayName;
  const rawFileName = String(filePath ?? '').split('/').pop() || String(filePath ?? '');

  return {
    dirPath: displayName.includes('/') ? displayName.slice(0, displayName.lastIndexOf('/')) : '',
    displayName,
    fileName,
    filePath,
    rawFileName,
    lowerDisplayName: displayName.toLowerCase(),
    lowerFileName: fileName.toLowerCase(),
    lowerPath: String(filePath).toLowerCase(),
    lowerRawFileName: rawFileName.toLowerCase(),
  };
}

export function findFileSearchMatch(entry, query, caseSensitive = false) {
  const fileNameStart = entry.displayName.length - entry.fileName.length;
  const displayName = caseSensitive ? entry.displayName : entry.lowerDisplayName;
  const searches = [
    [caseSensitive ? entry.fileName : entry.lowerFileName, fileNameStart, 100],
    [displayName, 0, 50],
    [caseSensitive ? entry.rawFileName : entry.lowerRawFileName, fileNameStart, 40],
    [caseSensitive ? entry.filePath : entry.lowerPath, 0, 25],
  ];

  for (const [text, offset, baseScore] of searches) {
    const index = text.indexOf(query);
    if (index >= 0) {
      return {
        indices: createRangeIndices(index + offset, query.length),
        score: baseScore + (1 / text.length),
      };
    }
  }

  return findFuzzyMatch(displayName, query);
}

function withinOneEdit(word, query) {
  if (Math.abs(word.length - query.length) > 1) return false;
  let i = 0;
  while (i < word.length && word[i] === query[i]) i++;
  if (word.length !== query.length) {
    return word.slice(i + Number(word.length > query.length)) === query.slice(i + Number(query.length > word.length));
  }
  return word.slice(i + 1) === query.slice(i + 1)
    || (word[i] === query[i + 1] && word[i + 1] === query[i] && word.slice(i + 2) === query.slice(i + 2));
}

export function matchSwitcherFile(entry, query, words, caseSensitive = false) {
  const direct = findFileSearchMatch(entry, query, caseSensitive);
  const path = caseSensitive ? entry.filePath : entry.lowerPath;
  if (direct && path.includes(query)) return direct;
  if (words.length > 1) {
    const rawName = caseSensitive ? entry.rawFileName : entry.lowerRawFileName;
    const name = keywordMatch(rawName, words);
    const match = name ?? keywordMatch(path, words);
    if (match) {
      const offset = name ? path.length - rawName.length : 0;
      return {
        indices: match.positions.flatMap((position, i) => createRangeIndices(offset + position, words[i].length)),
        score: (name ? 85 : 45) + 1 / match.span,
      };
    }
  }
  if (!caseSensitive && query.length >= 5 && words.length === 1) {
    for (const [word] of entry.lowerFileName.matchAll(/[\p{L}\p{N}]+/gu)) {
      if (withinOneEdit(word, query)) {
        const start = entry.displayName.length - entry.fileName.length + entry.lowerFileName.indexOf(word);
        return { indices: createRangeIndices(start, word.length), score: 35 };
      }
    }
  }
  return direct && { ...direct, score: Math.min(30, direct.score) };
}

export function searchTextCase(text, caseSensitive) {
  return caseSensitive ? text : text.toLowerCase();
}

export const MAX_SEARCH_KEYWORDS = 8;

// Match the original text so Unicode case folding cannot shift the returned index.
export function literalPattern(value, caseSensitive) {
  return new RegExp(RegExp.escape(value), caseSensitive ? 'gu' : 'giu');
}

export function searchKeywords(query) {
  const words = [...new Set(query.trim().split(/\s+/u))];
  return words.length > MAX_SEARCH_KEYWORDS ? [query] : words;
}

export function keywordMatch(text, words) {
  const positions = words.map((word) => text.indexOf(word));
  if (positions.includes(-1)) return null;
  const start = Math.min(...positions);
  const end = Math.max(...positions.map((position, i) => position + words[i].length));
  return { positions, span: end - start };
}

import { createFileSearchEntry, findFileSearchMatch } from './file-search.js';
import { matchWikiEmbed } from './wiki-embed.js';

const MAX_VISIBLE_RESULTS = 30;

function compareMatches(left, right) {
  return right.match.score - left.match.score
    || left.entry.lowerPath.localeCompare(right.entry.lowerPath);
}

// Search only the text before the caret in the current editable run.
// Return offsets in that text so each editor can apply its own transaction.
export function wikiLinkSuggestions(getFileList) {
  let lastFileList = null;
  let lastEmbed = false;
  let fileList;
  let cachedEntries = null;

  return (textBefore) => {
    const openIndex = textBefore.lastIndexOf('[[');
    if (openIndex === -1) {
      return null;
    }

    // Check there's no `]]` between the `[[` and the cursor
    const afterOpen = textBefore.slice(openIndex + 2);
    if (afterOpen.includes(']]')) {
      return null;
    }

    const query = afterOpen.trim().toLowerCase().replace(/\s+/gu, ' ');
    const from = openIndex + 2;
    const embed = textBefore[openIndex - 1] === '!';
    const files = getFileList(embed);
    if (files !== lastFileList || embed !== lastEmbed) {
      lastFileList = files;
      lastEmbed = embed;
      fileList = embed ? files.filter((path) => matchWikiEmbed('![[' + path + ']]')?.[1] === path) : files;
      cachedEntries = null;
    }

    const matches = query ? [] : fileList.slice(0, MAX_VISIBLE_RESULTS)
      .map((filePath) => ({ entry: createFileSearchEntry(filePath) }));
    if (query) {
      cachedEntries ??= fileList.map((filePath) => createFileSearchEntry(filePath));
      for (const entry of cachedEntries) {
        const match = findFileSearchMatch(entry, query);
        if (!match) {
          continue;
        }

        const candidate = { entry, match };
        if (matches.length === MAX_VISIBLE_RESULTS
          && compareMatches(candidate, matches[MAX_VISIBLE_RESULTS - 1]) >= 0) {
          continue;
        }

        const index = matches.findIndex((current) => compareMatches(candidate, current) < 0);
        if (index === -1) {
          matches.push(candidate);
        } else {
          matches.splice(index, 0, candidate);
        }
        if (matches.length > MAX_VISIBLE_RESULTS) {
          matches.pop();
        }
      }
    }

    const options = matches
      .map(({ entry }) => ({
        label: entry.filePath,
        displayLabel: entry.rawFileName,
        detail: entry.dirPath || undefined,
      }));

    return options.length ? { from, options, embed } : null;
  };
}

function applyWikiLink(view, completion, from, to) {
  const end = view.state.sliceDoc(to, to + 2) === ']]' ? to + 2 : to;
  const insert = completion.label + ']]';
  view.dispatch({
    changes: { from, to: end, insert },
    selection: { anchor: from + insert.length },
  });
}

/** @returns {import('@codemirror/autocomplete').CompletionSource} */
export function wikiLinkCompletions(getFileList) {
  const suggest = wikiLinkSuggestions(getFileList);
  return ({ state, pos }) => {
    const line = state.doc.lineAt(pos);
    const result = suggest(line.text.slice(0, pos - line.from));
    if (!result) return null;
    return {
      from: line.from + result.from,
      options: result.options.map((option) => ({ ...option, type: 'text', apply: applyWikiLink })),
      filter: false,
    };
  };
}

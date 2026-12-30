import test from 'node:test';
import assert from 'node:assert/strict';

import { renderMarkdownDiffHtml } from '../../src/client/presentation/diff-rendered-markdown.js';

test('renderMarkdownDiffHtml marks paragraph replacements with del and ins spans', () => {
  const html = renderMarkdownDiffHtml({
    hunks: [{
      header: '@@ -1,3 +1,3 @@',
      lines: [
        { type: 'context', content: '# Notes' },
        { type: 'context', content: '' },
        { type: 'deletion', content: 'The quick brown fox.' },
        { type: 'addition', content: 'The quick red fox.' },
      ],
    }],
  });

  assert.match(html, /<h1>Notes<\/h1>/u);
  assert.match(html, /<del class="diff-render-del">The quick brown fox\.<\/del>/u);
  assert.match(html, /<ins class="diff-render-add">The quick red fox\.<\/ins>/u);
  assert.doesNotMatch(html, /\u2063/u);
});

test('renderMarkdownDiffHtml keeps markdown tables rendered and tints changed cells', () => {
  const html = renderMarkdownDiffHtml({
    hunks: [{
      header: '@@ -1,4 +1,5 @@',
      lines: [
        { type: 'context', content: '| Name | Value |' },
        { type: 'context', content: '| --- | --- |' },
        { type: 'deletion', content: '| old | 1 |' },
        { type: 'addition', content: '| new | 2 |' },
        { type: 'addition', content: '| extra | 3 |' },
      ],
    }],
  });

  assert.match(html, /<table>/u);
  assert.match(html, /<th>Name<\/th>/u);
  assert.match(html, /<td><del class="diff-render-del">old<\/del><\/td>/u);
  assert.match(html, /<td><ins class="diff-render-add">new<\/ins><\/td>/u);
  assert.match(html, /<td><ins class="diff-render-add">extra<\/ins><\/td>/u);
  assert.doesNotMatch(html, /\u2063/u);
});

test('renderMarkdownDiffHtml tints changed lines inside code and diagram fences', () => {
  const html = renderMarkdownDiffHtml({
    hunks: [{
      header: '@@ -1,4 +1,5 @@',
      lines: [
        { type: 'context', content: '```mermaid' },
        { type: 'context', content: 'graph TD' },
        { type: 'deletion', content: 'A-->B' },
        { type: 'addition', content: 'A-->C' },
        { type: 'context', content: '```' },
      ],
    }],
  });

  assert.match(html, /<pre><code class="language-mermaid">/u);
  assert.match(html, /<span class="diff-render-del">A--&gt;B<\/span>/u);
  assert.match(html, /<span class="diff-render-add">A--&gt;C<\/span>/u);
  assert.doesNotMatch(html, /\u2063/u);
});

test('renderMarkdownDiffHtml escapes markup in changed prose and skips git note lines', () => {
  const html = renderMarkdownDiffHtml({
    hunks: [{
      header: '@@ -1 +1 @@',
      lines: [
        { type: 'deletion', content: '<img src=x onerror=alert(1)>' },
        { type: 'addition', content: 'plain replacement' },
        { type: 'note', content: '\\ No newline at end of file' },
      ],
    }],
  });

  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/u);
  assert.doesNotMatch(html, /<img/u);
  assert.doesNotMatch(html, /No newline at end of file/u);
  assert.match(html, /<ins class="diff-render-add">plain replacement<\/ins>/u);
});

test('renderMarkdownDiffHtml reports an empty state when a file has no hunks', () => {
  const html = renderMarkdownDiffHtml({ hunks: [] });
  assert.match(html, /diff-empty-state/u);
});

test('word granularity merges paired lines and marks only changed words', () => {
  const html = renderMarkdownDiffHtml({
    hunks: [{
      header: '@@ -1 +1 @@',
      lines: [
        { type: 'deletion', content: 'The quick brown fox jumps.' },
        { type: 'addition', content: 'The quick red fox jumps.' },
      ],
    }],
  }, { granularity: 'word' });

  assert.match(html, /<p>The quick <del class="diff-render-del">brown<\/del><ins class="diff-render-add">red<\/ins> fox jumps\.<\/p>/u);
  assert.doesNotMatch(html, /\u2063/u);
});

test('word granularity keeps tables rendered and tints only changed cell words', () => {
  const html = renderMarkdownDiffHtml({
    hunks: [{
      header: '@@ -3 +3 @@',
      lines: [
        { type: 'context', content: '| Name | Value |' },
        { type: 'context', content: '| --- | --- |' },
        { type: 'deletion', content: '| a | old |' },
        { type: 'addition', content: '| a | new |' },
      ],
    }],
  }, { granularity: 'word' });

  assert.match(html, /<table>/u);
  assert.match(html, /<td>a<\/td>/u);
  assert.match(html, /<td><del class="diff-render-del">old<\/del><ins class="diff-render-add">new<\/ins><\/td>/u);
});

test('word granularity never lets a change run cross table cell boundaries', () => {
  const html = renderMarkdownDiffHtml({
    hunks: [{
      header: '@@ -4 +4 @@',
      lines: [
        { type: 'context', content: '| a | b | c |' },
        { type: 'context', content: '| --- | --- | --- |' },
        { type: 'deletion', content: '| x |old| z |' },
        { type: 'addition', content: '| x | new | z |' },
      ],
    }],
  }, { granularity: 'word' });

  // A del/ins run that swallowed the pipe would split the row mid-run and
  // shatter the table; markers must stay inside their cell.
  assert.match(html, /<table>/u);
  assert.match(html, /<td>x<\/td>/u);
  assert.match(html, /<td><del class="diff-render-del">old<\/del><ins class="diff-render-add">new<\/ins><\/td>/u);
  assert.doesNotMatch(html, /<del[^>]*>(?:(?!<\/del>)[\s\S])*<\/td>/u);
  assert.doesNotMatch(html, /<ins[^>]*>(?:(?!<\/ins>)[\s\S])*<\/td>/u);
});

test('word granularity merges tight table rows cell by cell', () => {
  const html = renderMarkdownDiffHtml({
    hunks: [{
      header: '@@ -1 +1 @@',
      lines: [
        { type: 'context', content: '|Name|Value|' },
        { type: 'context', content: '|---|---|' },
        { type: 'deletion', content: '|a|old|' },
        { type: 'addition', content: '|a|new|' },
      ],
    }],
  }, { granularity: 'word' });

  assert.match(html, /<table>/u);
  assert.match(html, /<td>a<\/td>/u);
  assert.match(html, /<td><del class="diff-render-del">old<\/del><ins class="diff-render-add">new<\/ins><\/td>/u);
  assert.doesNotMatch(html, /<del[^>]*>(?:(?!<\/del>)[\s\S])*<\/td>/u);
  assert.doesNotMatch(html, /<ins[^>]*>(?:(?!<\/ins>)[\s\S])*<\/td>/u);
});

test('word granularity falls back to line marks for unpairable or structural changes', () => {
  const html = renderMarkdownDiffHtml({
    hunks: [{
      header: '@@ -1,4 +1,4 @@',
      lines: [
        { type: 'deletion', content: '- item text' },
        { type: 'addition', content: 'plain replacement text' },
        { type: 'context', content: '```js' },
        { type: 'deletion', content: 'const a = 1;' },
        { type: 'addition', content: 'const a = 2;' },
        { type: 'context', content: '```' },
      ],
    }],
  }, { granularity: 'word' });

  // Prefix mismatch: both changed lines keep whole-line marks.
  assert.match(html, /<del class="diff-render-del">item text<\/del>/u);
  assert.match(html, /<ins class="diff-render-add">plain replacement text<\/ins>/u);
  // Inside fences the tint stays line-level per full line.
  assert.match(html, /<span class="diff-render-del">const a = 1;<\/span>/u);
  assert.match(html, /<span class="diff-render-add">const a = 2;<\/span>/u);
});

test('word granularity keeps dissimilar pairs on adjacent lines instead of merging', () => {
  const html = renderMarkdownDiffHtml({
    hunks: [{
      header: '@@ -1 +1 @@',
      lines: [
        { type: 'deletion', content: 'Completely different approach' },
        { type: 'addition', content: 'Entirely unrelated wording' },
      ],
    }],
  }, { granularity: 'word' });

  // Whole-line marks, one below the other — no shared-word merged line.
  assert.match(html, /<del class="diff-render-del">Completely different approach<\/del>/u);
  assert.match(html, /<ins class="diff-render-add">Entirely unrelated wording<\/ins>/u);
  assert.doesNotMatch(html, /<\/del><ins/u);
});

test('word granularity keeps mostly-different pairs apart but still merges a shared third', () => {
  const mostlyDifferent = renderMarkdownDiffHtml({
    hunks: [{
      header: '@@ -1 +1 @@',
      lines: [
        { type: 'deletion', content: 'alpha beta gamma delta' },
        { type: 'addition', content: 'alpha zeta eta theta' },
      ],
    }],
  }, { granularity: 'word' });
  assert.doesNotMatch(mostlyDifferent, /<\/del><ins/u);

  const sharesThird = renderMarkdownDiffHtml({
    hunks: [{
      header: '@@ -1 +1 @@',
      lines: [
        { type: 'deletion', content: 'one two three' },
        { type: 'addition', content: 'one four five' },
      ],
    }],
  }, { granularity: 'word' });
  // Still one merged line; the two adjacent edits group into one struck run
  // followed by one added run instead of alternating word by word.
  assert.match(sharesThird, /one <del class="diff-render-del">two three<\/del><ins class="diff-render-add">four five<\/ins>/u);
  assert.doesNotMatch(sharesThird, /<del class="diff-render-del">one/u);
});

test('word granularity groups sequential changes into one struck run then one added run', () => {
  const html = renderMarkdownDiffHtml({
    hunks: [{
      header: '@@ -1 +1 @@',
      lines: [
        { type: 'deletion', content: 'dispatches Cube Runs, hands out on Secrets, requests tokens back, signs humans in' },
        { type: 'addition', content: 'dispatches Cube Runs, passes Secrets that need a Secret and inserts it, requests tokens back, signs humans in' },
      ],
    }],
  }, { granularity: 'word' });

  // Every deleted word is struck once, every added word is inserted once,
  // even when the word diff interleaves them.
  assert.match(html, /dispatches Cube Runs, <del class="diff-render-del">hands out on Secrets,<\/del><ins class="diff-render-add">passes Secrets that need a Secret and inserts it,<\/ins> requests/u);
  // Only one del span and one ins span for the whole merged region.
  assert.equal((html.match(/<del /gu) ?? []).length, 1);
  assert.equal((html.match(/<ins /gu) ?? []).length, 1);
});

test('merged snapshot mode keeps a table whole even when hunk context lacks the header', () => {
  const after = '# Title\n\n| Col | Val |\n| --- | --- |\n| a | new |\n';
  const html = renderMarkdownDiffHtml({
    markdownAfterSource: after,
    hunks: [{
      header: '@@ -5 +5 @@',
      lines: [
        { type: 'deletion', oldLine: 5, newLine: null, content: '| a | old |' },
        { type: 'addition', oldLine: null, newLine: 5, content: '| a | new |' },
      ],
    }],
  }, { granularity: 'line' });

  assert.match(html, /<table>/u);
  assert.match(html, /<th>Col<\/th>/u);
  assert.match(html, /<del class="diff-render-del">old<\/del>/u);
  assert.match(html, /<ins class="diff-render-add">new<\/ins>/u);
  // header row + struck old row + inserted new row, with no duplicated lines.
  assert.equal((html.match(/<tr>/g) ?? []).length, 3);
});

test('merged snapshot mode hides yaml frontmatter from the rendered view', () => {
  const after = '---\ntitle: Draft Marker\n---\n\n# Title\n\nbody text\n';
  const html = renderMarkdownDiffHtml({
    markdownAfterSource: after,
    hunks: [{
      header: '@@ -5 +5 @@',
      lines: [
        { type: 'deletion', oldLine: 5, newLine: null, content: '# Title' },
        { type: 'addition', oldLine: null, newLine: 5, content: '# New Title' },
      ],
    }],
  }, { granularity: 'line' });

  assert.doesNotMatch(html, /Draft Marker/u);
  assert.match(html, /<h1><del class="diff-render-del">Title<\/del><\/h1>/u);
});

test('changed mermaid fences render a placeholder above the diffed source', () => {
  const after = 'Intro\n\n```mermaid\ngraph TD\nA-->C\n```\n\nEnd\n';
  const html = renderMarkdownDiffHtml({
    markdownAfterSource: after,
    hunks: [{
      header: '@@ -4 +4 @@',
      lines: [
        { type: 'context', oldLine: 3, newLine: 3, content: '```mermaid' },
        { type: 'context', oldLine: 4, newLine: 4, content: 'graph TD' },
        { type: 'deletion', oldLine: 5, newLine: null, content: 'A-->B' },
        { type: 'addition', oldLine: null, newLine: 5, content: 'A-->C' },
        { type: 'context', oldLine: 6, newLine: 6, content: '```' },
      ],
    }],
  });

  assert.match(html, /data-diff-diagram="mermaid"/u);
  assert.match(html, /<pre class="diff-diagram-source" hidden>graph TD\nA--&gt;C<\/pre>/u);
  // The diff source still shows the struck old edge below the placeholder.
  assert.match(html, /<span class="diff-render-del">A--&gt;B<\/span>/u);
  assert.equal((html.match(/data-diff-diagram/g) ?? []).length, 1);
});

test('mermaid fences render diagrams whether or not they changed', () => {
  const unchanged = renderMarkdownDiffHtml({
    markdownAfterSource: '```mermaid\ngraph TD\nA-->B\n```\n',
    hunks: [{
      header: '@@ -2 +2 @@',
      lines: [{ type: 'context', oldLine: 2, newLine: 2, content: 'graph TD' }],
    }],
  });
  // The diagram renders as a diagram; its source is not shown.
  assert.match(unchanged, /data-diff-diagram="mermaid"/u);
  assert.match(unchanged, /graph TD/u);
  assert.doesNotMatch(unchanged, /<pre><code/u);

  const deleted = renderMarkdownDiffHtml({
    markdownAfterSource: 'Doc\n\nEnd\n',
    hunks: [{
      header: '@@ -1,6 +1,3 @@',
      lines: [
        { type: 'context', oldLine: 1, newLine: 1, content: 'Doc' },
        { type: 'deletion', oldLine: 2, newLine: null, content: '```mermaid' },
        { type: 'deletion', oldLine: 3, newLine: null, content: 'graph TD' },
        { type: 'deletion', oldLine: 4, newLine: null, content: 'A-->B' },
        { type: 'deletion', oldLine: 5, newLine: null, content: '```' },
        { type: 'context', oldLine: 6, newLine: 2, content: '' },
        { type: 'context', oldLine: 7, newLine: 3, content: 'End' },
      ],
    }],
  });
  // Fully deleted: nothing to render, just the struck source.
  assert.doesNotMatch(deleted, /data-diff-diagram/u);
  assert.match(deleted, /<span class="diff-render-del">A--&gt;B<\/span>/u);
});

test('word granularity merges digit-only edits onto one line', () => {
  const html = renderMarkdownDiffHtml({
    markdownAfterSource: 'max_connections=96\n',
    hunks: [{
      header: '@@ -1 +1 @@',
      lines: [
        { type: 'deletion', oldLine: 1, newLine: null, content: 'max_connections=64' },
        { type: 'addition', oldLine: null, newLine: 1, content: 'max_connections=96' },
      ],
    }],
  }, { granularity: 'word' });

  // Digit runs are their own tokens, so only 64→96 is marked, and the struck
  // and added numbers stay visually separate (~~64~~ 96, not ~~64~~96).
  assert.match(html, /max_connections=<del class="diff-render-del">64<\/del> <ins class="diff-render-add">96<\/ins>/u);
});

test('line granularity keeps the table when a column is added to every row', () => {
  // Adding a column changes the pipe count of header and separator together.
  // Pairing struck and added lines one-by-one would put the old header/
  // separator pair where the parser needs the new one, collapsing the whole
  // table into a paragraph.
  const html = renderMarkdownDiffHtml({
    hunks: [{
      header: '@@ -1,3 +1,3 @@',
      lines: [
        { type: 'deletion', content: '| a | b |' },
        { type: 'deletion', content: '| --- | --- |' },
        { type: 'deletion', content: '| 1 | 2 |' },
        { type: 'addition', content: '| a | b | c |' },
        { type: 'addition', content: '| --- | --- | --- |' },
        { type: 'addition', content: '| 1 | 2 | 3 |' },
      ],
    }],
  }, { granularity: 'line' });

  assert.match(html, /<table>/u);
  assert.match(html, /<th><del class="diff-render-del">a<\/del><\/th>/u);
  // The added header/separator rows land inside the table body (extra cells
  // past the struck header's column count are dropped by markdown-it).
  assert.match(html, /<td><ins class="diff-render-add">a<\/ins><\/td>/u);
  assert.doesNotMatch(html, /\u2063/u);
});

test('word granularity keeps the table when a column is added to every row', () => {
  // Same change as the line-level case: the word merge must bail out (cell
  // counts differ) and the line-level fallback must still keep the table.
  const html = renderMarkdownDiffHtml({
    hunks: [{
      header: '@@ -1,3 +1,3 @@',
      lines: [
        { type: 'deletion', content: '| a | b |' },
        { type: 'deletion', content: '| --- | --- |' },
        { type: 'deletion', content: '| 1 | 2 |' },
        { type: 'addition', content: '| a | b | c |' },
        { type: 'addition', content: '| --- | --- | --- |' },
        { type: 'addition', content: '| 1 | 2 | 3 |' },
      ],
    }],
  }, { granularity: 'word' });

  assert.match(html, /<table>/u);
  assert.match(html, /<td><ins class="diff-render-add">a<\/ins><\/td>/u);
  assert.doesNotMatch(html, /\u2063/u);
});

test('line granularity keeps tables with escaped pipes in changed cells', () => {
  // A literal cell pipe is escaped as "\|". Wrapping each cell had to split
  // on raw pipes; moving the marker between the backslash and the pipe made
  // the escaped pipe a real cell boundary, so the header no longer matched
  // the separator column count and the table collapsed to plain text.
  const html = renderMarkdownDiffHtml({
    hunks: [{
      header: '@@ -2,3 +2,3 @@',
      lines: [
        { type: 'context', content: '| Name | Value |' },
        { type: 'context', content: '| --- | --- |' },
        { type: 'deletion', content: '| a \\| x | 1 |' },
        { type: 'addition', content: '| a \\| y | 1 |' },
      ],
    }],
  }, { granularity: 'line' });

  assert.match(html, /<table>/u);
  assert.match(html, /<th>Name<\/th>/u);
  assert.match(html, /<td><del class="diff-render-del">a \| x<\/del><\/td>/u);
  assert.match(html, /<td><ins class="diff-render-add">a \| y<\/ins><\/td>/u);
  assert.doesNotMatch(html, /\u2063/u);
});

test('word granularity keeps tables with escaped pipes in changed cells', () => {
  const html = renderMarkdownDiffHtml({
    hunks: [{
      header: '@@ -2,3 +2,3 @@',
      lines: [
        { type: 'context', content: '| Name | Value |' },
        { type: 'context', content: '| --- | --- |' },
        { type: 'deletion', content: '| a \\| x | 1 |' },
        { type: 'addition', content: '| a \\| y | 1 |' },
      ],
    }],
  }, { granularity: 'word' });

  assert.match(html, /<table>/u);
  // The escaped pipe stays a literal inside the shared cell text; only the
  // word after it is marked.
  assert.match(html, /<td>a \| <del class="diff-render-del">x<\/del><ins class="diff-render-add">y<\/ins><\/td>/u);
  assert.doesNotMatch(html, /\u2063/u);
});

test('blockquote table header and separator edits keep the table inside the quote', () => {
  // The block prefix must be handled before table/separator detection: a
  // marker in front of the first pipe of a quoted header or separator line
  // stops the line from parsing as a table line at all.
  const html = renderMarkdownDiffHtml({
    hunks: [{
      header: '@@ -1,4 +1,4 @@',
      lines: [
        { type: 'deletion', content: '> | a | b |' },
        { type: 'deletion', content: '> | --- | --- |' },
        { type: 'addition', content: '> | a | c |' },
        { type: 'addition', content: '> | --- | --- | --- |' },
        { type: 'context', content: '> | 1 | 2 |' },
      ],
    }],
  }, { granularity: 'line' });

  assert.match(html, /<blockquote>/u);
  assert.match(html, /<table>/u);
  assert.match(html, /<th><del class="diff-render-del">a<\/del><\/th>/u);
  assert.match(html, /<ins class="diff-render-add">c<\/ins>/u);
  assert.doesNotMatch(html, /\u2063/u);
});

test('word granularity keeps the blockquote prefix on merged quoted table rows', () => {
  const html = renderMarkdownDiffHtml({
    hunks: [{
      header: '@@ -1 +1 @@',
      lines: [
        { type: 'deletion', content: '> | a |' },
        { type: 'addition', content: '> | aZ |' },
        { type: 'context', content: '> | --- |' },
        { type: 'context', content: '> | 9 |' },
      ],
    }],
  }, { granularity: 'word' });

  assert.match(html, /<blockquote>/u);
  assert.match(html, /<table>/u);
  assert.match(html, /<th><del class="diff-render-del">a<\/del><ins class="diff-render-add">aZ<\/ins><\/th>/u);
});

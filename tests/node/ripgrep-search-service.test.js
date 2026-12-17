import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  RipgrepSearchService,
  parseRipgrepJson,
  searchExcalidrawSceneText,
} from '../../src/server/infrastructure/search/ripgrep-search-service.js';

function rgMatch({ file, line = 1, text, start, end }) {
  return JSON.stringify({
    data: {
      line_number: line,
      lines: { text },
      path: { text: file },
      submatches: [
        {
          end,
          match: { text: text.slice(start, end) },
          start,
        },
      ],
    },
    type: 'match',
  });
}

test('parseRipgrepJson groups matches by file and preserves line snippets', () => {
  const payload = [
    rgMatch({
      end: 11,
      file: './docs/guide.md',
      line: 3,
      start: 5,
      text: 'Find needle here\n',
    }),
    rgMatch({
      end: 13,
      file: './docs/guide.md',
      line: 8,
      start: 7,
      text: 'Second needle here\n',
    }),
    rgMatch({
      end: 6,
      file: './notes/today.mmd',
      line: 1,
      start: 0,
      text: 'needle diagram\n',
    }),
  ].join('\n');

  const result = parseRipgrepJson(payload, {
    maxFiles: 10,
    maxSnippetsPerFile: 5,
    query: 'needle',
  });

  assert.equal(result.ok, true);
  assert.equal(result.matchCount, 3);
  assert.equal(result.files.length, 2);
  assert.equal(result.files[0].file, 'docs/guide.md');
  assert.equal(result.files[0].kind, 'markdown');
  assert.equal(result.files[0].matchCount, 2);
  assert.deepEqual(result.files[0].snippets[0], {
    column: 6,
    line: 3,
    matchEnd: 11,
    matchStart: 5,
    text: 'Find needle here',
  });
  assert.equal(result.files[1].kind, 'mermaid');
});
test('parseRipgrepJson applies path, kind, and snippet filters before file limits', () => {
  const payload = [
    ['./docs/guide.md', 1, 'needle\n'],
    ['./docs/guide.md', 2, 'needle again\n'],
    ['./docs/diagram.mmd', 1, 'needle\n'],
    ['./other/note.md', 1, 'needle\n'],
  ].map(([file, line, text]) => rgMatch({
    end: 6,
    file,
    line,
    start: 0,
    text,
  })).join('\n');

  const result = parseRipgrepJson(payload, {
    kinds: ['markdown'],
    maxFiles: 1,
    maxSnippetsPerFile: 1,
    prefix: 'docs',
    query: 'needle',
  });

  assert.deepEqual(result.files.map(({ file }) => file), ['docs/guide.md']);
  assert.equal(result.files[0].matchCount, 2);
  assert.equal(result.files[0].snippets.length, 1);
  assert.equal(result.truncated, true);
});


test('parseRipgrepJson converts ripgrep byte offsets to UTF-16 columns', () => {
  const text = 'Prefix 😄 needle here\n';
  const matchStart = Buffer.byteLength('Prefix 😄 ', 'utf8');
  const matchEnd = matchStart + Buffer.byteLength('needle', 'utf8');

  const result = parseRipgrepJson(rgMatch({
    end: matchEnd,
    file: './unicode.md',
    line: 4,
    start: matchStart,
    text,
  }), {
    maxFiles: 10,
    maxSnippetsPerFile: 5,
    query: 'needle',
  });

  assert.deepEqual(result.files[0].snippets[0], {
    column: 11,
    line: 4,
    matchEnd: 16,
    matchStart: 10,
    text: 'Prefix 😄 needle here',
  });
});

test('parseRipgrepJson marks files truncated after the snippet limit', () => {
  const payload = Array.from({ length: 6 }, (_, index) => rgMatch({
    end: 6,
    file: './many.md',
    line: index + 1,
    start: 0,
    text: 'needle\n',
  })).join('\n');

  const result = parseRipgrepJson(payload, {
    maxFiles: 10,
    maxSnippetsPerFile: 5,
    query: 'needle',
  });

  assert.equal(result.truncated, true);
  assert.equal(result.files[0].truncated, true);
  assert.equal(result.files[0].matchCount, 6);
  assert.equal(result.files[0].snippets.length, 5);
});

test('RipgrepSearchService reports unavailable when rg is missing', async () => {
  const missing = new Error('spawn rg ENOENT');
  missing.code = 'ENOENT';
  const service = new RipgrepSearchService({
    execFileImpl: async () => {
      throw missing;
    },
    vaultDir: '/tmp/vault',
  });

  const config = await service.initialize();
  assert.equal(config.available, false);
  assert.equal(config.backend, 'ripgrep');
  assert.match(config.unavailableReason, /not installed/i);

  await assert.rejects(
    service.search({ query: 'needle' }),
    /requires ripgrep/i,
  );
});

test('RipgrepSearchService searches with safe rg args and handles no matches', async () => {
  const calls = [];
  const noMatches = new Error('no matches');
  noMatches.code = 1;
  const service = new RipgrepSearchService({
    execFileImpl: async (command, args, options) => {
      calls.push({ args, command, options });
      if (args[0] === '--version') {
        return { stdout: 'ripgrep 14.1.0\n' };
      }
      throw noMatches;
    },
    vaultDir: '/tmp/vault',
  });

  await service.initialize();
  const result = await service.search({ query: 'needle' });

  assert.equal(result.ok, true);
  assert.equal(result.files.length, 0);
  assert.equal(calls[1].command, 'rg');
  assert.equal(calls[1].options.cwd, '/tmp/vault');
  assert.equal(calls[1].args.includes('--json'), true);
  assert.equal(calls[1].args.includes('--fixed-strings'), true);
  const maxCountIndex = calls[1].args.indexOf('--max-count');
  assert.equal(calls[1].args[maxCountIndex + 1], '6');
  assert.equal(calls[1].args.includes('*.drawio'), true);
  assert.equal(calls[1].args.includes('*.excalidraw'), false);
  assert.equal(calls[1].args.includes('!node_modules/**'), true);
  assert.equal(calls[1].args.includes('!.obsidian/**'), true);
  assert.equal(calls[1].args.includes('!.trash/**'), true);
  assert.equal(calls[1].args.includes('--word-regexp'), false);
  await service.search({ query: 'needle', wholeWord: true });
  assert.equal(calls[2].args.includes('--word-regexp'), true);
});

test('RipgrepSearchService marks results truncated when Excalidraw search is skipped', async () => {
  const service = new RipgrepSearchService({
    execFileImpl: async (_command, args) => args[0] === '--version'
      ? { stdout: 'ripgrep 14.1.0\n' }
      : {
          stdout: rgMatch({
            end: 6,
            file: './note.md',
            start: 0,
            text: 'needle\n',
          }),
        },
    vaultDir: '/tmp/vault',
  });
  await service.initialize();

  assert.equal((await service.search({ limit: 1, query: 'needle' })).truncated, true);
  assert.equal((await service.search({
    kinds: ['markdown'],
    limit: 1,
    query: 'needle',
  })).truncated, false);
});

test('Excalidraw text search skips symlinked files and directories', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'collabmd-search-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const vaultDir = join(root, 'vault');
  const outside = join(root, 'outside');
  await mkdir(vaultDir);
  await mkdir(outside);
  const scene = JSON.stringify({ elements: [{ type: 'text', text: 'search needle' }] });
  await writeFile(join(vaultDir, 'visible.excalidraw'), scene);
  await writeFile(join(outside, 'external.excalidraw'), scene);
  await symlink(join(outside, 'external.excalidraw'), join(vaultDir, 'external.excalidraw'));
  await symlink(outside, join(vaultDir, 'linked'));

  const service = new RipgrepSearchService({
    execFileImpl: async () => ({ stdout: '' }),
    vaultDir,
  });
  await service.initialize();
  const result = await service.search({ query: 'needle' });
  assert.deepEqual(result.files.map(({ file }) => file), ['visible.excalidraw']);
});

test('global text search finds supported files with mixed-case extensions', async (t) => {
  const vaultDir = await mkdtemp(join(tmpdir(), 'collabmd-search-'));
  t.after(() => rm(vaultDir, { force: true, recursive: true }));
  await writeFile(join(vaultDir, 'GUIDE.MD'), 'search needle');
  await writeFile(join(vaultDir, 'Map.Excalidraw'), JSON.stringify({
    elements: [{ type: 'text', text: 'search needle' }],
  }));
  const service = new RipgrepSearchService({ vaultDir });
  await service.initialize();
  const result = await service.search({ query: 'needle' });
  assert.deepEqual(result.files.map(({ file }) => file).sort(), ['GUIDE.MD', 'Map.Excalidraw']);
});

test('RipgrepSearchService passes search limits and cancellation to rg', async () => {
  const calls = [];
  const service = new RipgrepSearchService({
    execFileImpl: async (command, args, options) => {
      calls.push({ args, command, options });
      if (args[0] === '--version') {
        return { stdout: 'ripgrep 14.1.0\n' };
      }
      return { stdout: '' };
    },
    maxBufferBytes: 8 * 1024 * 1024,
    maxFileSize: '5M',
    vaultDir: '/tmp/vault',
  });
  const controller = new AbortController();

  await service.initialize();
  await service.search({
    maxSnippetsPerFile: 2,
    query: 'needle',
    signal: controller.signal,
  });

  assert.equal(calls[1].options.maxBuffer, 8 * 1024 * 1024);
  assert.equal(calls[1].options.signal, controller.signal);
  const maxFileSizeIndex = calls[1].args.indexOf('--max-filesize');
  assert.equal(calls[1].args[maxFileSizeIndex + 1], '5M');
  const maxCountIndex = calls[1].args.indexOf('--max-count');
  assert.equal(calls[1].args[maxCountIndex + 1], '3');
});


test('ripgrep exclusions suppress stale live documents before filling the result limit', () => {
  const payload = ['live.md', 'closed.md'].map((file) => rgMatch({
    file: `./${file}`, line: 1, start: 0, end: 6, text: 'needle',
  })).join('\n');
  const result = parseRipgrepJson(payload, { excludedPaths: ['live.md'], maxFiles: 1, query: 'needle' });
  assert.deepEqual(result.files.map(({ file }) => file), ['closed.md']);
  assert.equal(result.truncated, false);
});

test('diagram search stops counting after the first match beyond the page', async (t) => {
  const vaultDir = await mkdtemp(join(tmpdir(), 'collabmd-search-'));
  t.after(() => rm(vaultDir, { force: true, recursive: true }));
  const scene = JSON.stringify({ elements: [{ type: 'text', text: 'needle label' }] });
  for (const name of ['a', 'b', 'c']) await writeFile(join(vaultDir, name + '.excalidraw'), scene);
  const service = new RipgrepSearchService({ vaultDir, execFileImpl: async () => ({ stdout: '' }) });
  await service.initialize();
  const result = await service.search({ query: 'needle', limit: 1 });
  assert.equal(result.files.length, 1);
  assert.equal(result.truncated, true);
  assert.equal(result.matchCount, 2);
  const reordered = await service.search({ keywords: true, query: 'label needle' });
  assert.equal(reordered.files.length, 3);
});

test('keyword search ranks nearby words and accepts matches across lines or paths before limiting files', async (t) => {
  const vaultDir = await mkdtemp(join(tmpdir(), 'collabmd-search-'));
  t.after(() => rm(vaultDir, { force: true, recursive: true }));
  for (const [file, text] of [
    ['unrelated.md', 'retry'],
    ['checkout.md', 'retry'],
    ['split.md', 'checkout\nretry'],
    ['loose.md', 'checkout with a delayed retry'],
    ['compact.md', 'checkout retry'],
  ]) await writeFile(join(vaultDir, file), text);
  const service = new RipgrepSearchService({ vaultDir });
  await service.initialize();
  const result = await service.search({ keywords: true, query: 'retry checkout', limit: 4 });
  const files = result.files.map(({ file }) => file);
  assert.deepEqual(files.slice(0, 2), ['compact.md', 'loose.md']);
  assert.deepEqual(files.slice(2).sort(), ['checkout.md', 'split.md']);
  assert.equal(result.files[0].snippets[0].matchEnd, 8);
});

test('frequent keywords do not crowd out a late match or exhaust a small output buffer', async (t) => {
  const vaultDir = await mkdtemp(join(tmpdir(), 'collabmd-search-'));
  t.after(() => rm(vaultDir, { force: true, recursive: true }));
  const repeated = 'common '.repeat(1200) + '\n';
  await writeFile(join(vaultDir, 'noise.md'), repeated.repeat(50));
  await writeFile(join(vaultDir, 'match.md'), repeated.repeat(40) + '🎯 rare common');
  const service = new RipgrepSearchService({
    maxBufferBytes: 128,
    vaultDir,
  });
  await service.initialize();
  const result = await service.search({ keywords: true, query: 'common rare' });
  assert.equal(result.truncated, false);
  assert.deepEqual(result.files.map(({ file }) => file), ['match.md']);
  const [snippet] = result.files[0].snippets;
  assert.equal(snippet.line, 41);
  assert.equal(snippet.column, 4);
  assert.equal(snippet.text.slice(snippet.matchStart, snippet.matchEnd), 'rare');
});

test('search capacity is shared across vaults, bounded and released after abort and failure', async () => {
  const running = [];
  const services = ['a', 'b'].map((vaultDir) => new RipgrepSearchService({
    vaultDir,
    execFileImpl: async (_command, args) => {
      if (args[0] === '--version') return { stdout: 'ripgrep' };
      const pending = Promise.withResolvers();
      running.push(pending);
      return pending.promise;
    },
  }));
  await Promise.all(services.map((service) => service.initialize()));
  const run = (index, signal) => services[index % 2].search({ kinds: ['markdown'], query: 'needle', signal });
  const controller = new AbortController();
  const first = run(0);
  const second = run(1);
  const cancelled = run(2, controller.signal);
  const waiting = Array.from({ length: 7 }, (_, i) => run(i));
  assert.equal(running.length, 2);
  await assert.rejects(run(3), { statusCode: 429 });
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  running[0].reject(new Error('scan failed'));
  await assert.rejects(first, /scan failed/);
  assert.equal(running.length, 3);
  for (let i = 1; i < 9; i++) {
    running[i].resolve({ stdout: '' });
    await [second, ...waiting][i - 1];
  }
  assert.equal(running.length, 9);
});

test('match case applies to literal text, reordered keywords, paths and visible diagram labels', async (t) => {
  const vaultDir = await mkdtemp(join(tmpdir(), 'collabmd-case-'));
  t.after(() => rm(vaultDir, { force: true, recursive: true }));
  await writeFile(join(vaultDir, 'Auth.md'), 'token TOKEN\n');
  await writeFile(join(vaultDir, 'other.md'), 'auth TOKEN\n');
  await writeFile(join(vaultDir, 'scene.excalidraw'), JSON.stringify({
    elements: [{ type: 'text', text: 'Auth TOKEN' }],
  }));
  const service = new RipgrepSearchService({ vaultDir });
  await service.initialize();
  const files = async (query, options) => (await service.search({ query, ...options })).files.map(({ file }) => file).sort();
  assert.deepEqual(await files('token'), ['Auth.md', 'other.md', 'scene.excalidraw']);
  assert.deepEqual(await files('token', { caseSensitive: true }), ['Auth.md']);
  const strict = { caseSensitive: true, keywords: true };
  assert.deepEqual(await files('TOKEN Auth', strict), ['Auth.md', 'scene.excalidraw']);
  assert.deepEqual(await files('TOKEN auth', strict), ['other.md']);
  assert.deepEqual(await files('Auth token', strict), ['Auth.md']);
  assert.deepEqual(await files('token auth', { keywords: true }), ['Auth.md', 'other.md', 'scene.excalidraw']);
});

test('combined search finds a new path without a cached file list and uses one scan for common terms', async (t) => {
  const vaultDir = await mkdtemp(join(tmpdir(), 'collabmd-search-'));
  t.after(() => rm(vaultDir, { force: true, recursive: true }));
  const service = new RipgrepSearchService({ vaultDir });
  await service.initialize();
  const scan = t.mock.method(service, 'execFileImpl');
  await writeFile(join(vaultDir, 'sample-full.md'), 'technical notes');
  const result = await service.search({ keywords: true, query: 'sample-full technical' });
  assert.deepEqual(result.files.map(({ file }) => file), ['sample-full.md']);
  assert.equal(scan.mock.callCount(), 1);
  scan.mock.resetCalls();
  const query = 'one two three four five six seven eight';
  for (let i = 0; i < 5; i++) await writeFile(join(vaultDir, `file-${i}.md`), query);
  const common = await service.search({ keywords: true, query, limit: 2 });
  assert.equal(common.files.length, 2);
  assert.equal(common.truncated, true);
  assert.equal(scan.mock.callCount(), 1);
});

test('a follow-up scan retains rare matches beyond the sample, including path hits', async (t) => {
  const vaultDir = await mkdtemp(join(tmpdir(), 'collabmd-search-'));
  t.after(() => rm(vaultDir, { force: true, recursive: true }));
  const names = ['a.md', 'b.md', 'c.md', 'd.md', 'late.md', 'rare.md'];
  for (const name of names) await writeFile(join(vaultDir, name), name === 'late.md' ? 'common rare' : 'common');
  const scans = [];
  const service = new RipgrepSearchService({
    vaultDir,
    execFileImpl: async (_command, args) => {
      if (args[0] === '--version') return { stdout: 'ripgrep' };
      scans.push(args);
      return { stdout: (scans.length === 1 ? names : ['late.md']).join('\0') + '\0' };
    },
  });
  await service.initialize();
  const result = await service.search({ keywords: true, query: 'common rare', limit: 2 });
  assert.deepEqual(result.files.map(({ file }) => file), ['late.md', 'rare.md']);
  assert.equal(scans.length, 2);
  assert.equal(scans[1][scans[1].indexOf('-e') + 1], 'rare');
});

test('keyword excerpts prefer the exact phrase and the closest terms at original Unicode columns', async (t) => {
  const vaultDir = await mkdtemp(join(tmpdir(), 'collabmd-search-'));
  t.after(() => rm(vaultDir, { force: true, recursive: true }));
  const service = new RipgrepSearchService({ vaultDir });
  await service.initialize();
  const prefix = 'İ API ' + 'x'.repeat(120) + ' ';
  await writeFile(join(vaultDir, 'notes.md'), prefix + 'API guide\n' + prefix + 'guide to API');
  const { files } = await service.search({ keywords: true, query: 'api guide' });
  const [exact, nearby] = files[0].snippets;
  assert.equal(exact.column, prefix.length + 1);
  assert.equal(exact.text.slice(exact.matchStart, exact.matchEnd), 'API guide');
  assert.equal(nearby.column, prefix.length + 1);
  assert.match(nearby.text, /guide to API/u);
});

test('diagram keywords span visible labels and paths with literal punctuation and original offsets', () => {
  const scene = { elements: [
    { type: 'text', text: 'İ C++' }, { type: 'text', text: 'Guide' },
    { type: 'text', text: 'Hidden', isDeleted: true },
  ] };
  const search = (query) => searchExcalidrawSceneText(scene, { file: 'docs.excalidraw', query, words: query.split(' ') });
  assert.equal(search('c++').snippets[0].column, 3);
  assert.equal(search('docs guide c++').snippets.length, 2);
  assert.equal(search('c++ hidden').matchCount, 0);
});

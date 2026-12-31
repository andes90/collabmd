import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile, readdir, stat } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { extractAssetPath } from './helpers/asset-path.js';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const clientDistDir = resolve(rootDir, 'dist/client');

test('workspace entry scripts, preloads and styles stay within startup byte budgets', async (t) => {
  const html = await readFile(resolve(clientDistDir, 'index.html'), 'utf8');
  const assets = new Set([...html.matchAll(/(?:src|href)="\.\/(assets\/[^"]+\.(?:js|css))"/gu)]
    .map((match) => match[1]));

  // Minified, before compression. Allow about 5% growth over 815,013 JS and 125,035 CSS bytes.
  for (const [extension, limit] of [['.js', 855_000], ['.css', 131_000]]) {
    const paths = [...assets].filter((path) => path.endsWith(extension));
    assert.ok(paths.length, `expected startup ${extension} assets`);
    const sizes = await Promise.all(paths.map(async (path) => (await stat(resolve(clientDistDir, path))).size));
    const bytes = sizes.reduce((total, size) => total + size, 0);
    t.diagnostic(`Startup ${extension}: ${bytes} bytes across ${paths.length} files (limit ${limit})`);
    assert.ok(bytes <= limit, `Startup ${extension} grew to ${bytes} bytes (limit ${limit}). Check eager imports: ${paths.join(', ')}`);
  }
});

test('client build emits hashed entry assets and bundled preview runtimes', async () => {
  const indexHtml = await readFile(resolve(clientDistDir, 'index.html'), 'utf8');
  const mainAssetPath = extractAssetPath(indexHtml, /src="\.\/(assets\/[^"]+\.js)"/, 'main bundle');
  const mainStylesheetPath = extractAssetPath(indexHtml, /href="\.\/(assets\/[^"]+-[A-Za-z0-9_-]{8,}\.css)"/, 'main stylesheet');
  const assetFileNames = await readdir(resolve(clientDistDir, 'assets'));
  const jsAssetPaths = assetFileNames
    .filter((fileName) => fileName.endsWith('.js'))
    .map((fileName) => resolve(clientDistDir, 'assets', fileName));
  const workerBundle = await Promise.all(jsAssetPaths.map(async (assetPath) => ({
    assetPath,
    content: await readFile(assetPath, 'utf8'),
  })));
  const workerReference = workerBundle
    .map(({ content }) => content.match(/\bpreview-render-worker-[A-Za-z0-9_-]+\.js\b/u)?.[0] || null)
    .find(Boolean);
  const pdfiumWasmReference = assetFileNames
    .find((fileName) => /^pdfium-[A-Za-z0-9_-]+\.wasm$/u.test(fileName));
  const embedPdfWorker = workerBundle
    .find(({ content }) => content.includes('Initializing PDF engine'));

  assert.ok(workerReference, 'expected built JS assets to reference hashed preview worker');
  assert.ok(embedPdfWorker, 'expected build to emit the EmbedPDF runtime');
  assert.ok(pdfiumWasmReference, 'expected build to emit PDFium WASM');
  await access(resolve(clientDistDir, mainAssetPath), fsConstants.R_OK);
  await access(resolve(clientDistDir, 'assets', workerReference), fsConstants.R_OK);
  await access(resolve(clientDistDir, 'assets', pdfiumWasmReference), fsConstants.R_OK);
  await access(resolve(clientDistDir, mainStylesheetPath), fsConstants.R_OK);
  assert.match(indexHtml, /defer[^>]*src="\.\/app-config\.js"|src="\.\/app-config\.js"[^>]*defer/);
  assert.doesNotMatch(indexHtml, /markdown-it-[^"]+\.js/);
  const shellImports = [...indexHtml.matchAll(/rel="modulepreload"[^>]+href="\.\/assets\/[^"]+\.js"/g)];
  assert.ok(shellImports.length > 0 && shellImports.length <= 12,
    `expected at most two batches of six shell imports, got ${shellImports.length}`);
  assert.doesNotMatch(indexHtml, /assets\/(?:editor-session|webmcp-diagram-renderer|yaml-frontmatter)-[^"]+\.js/);
  assert.equal(
    [...indexHtml.matchAll(/href="\.\/assets\/[^"]+\.css"/g)].length,
    1,
    'expected a single render-blocking stylesheet',
  );
  assert.doesNotMatch(indexHtml, /assets\/vendor\/highlight\/github-dark\.min\.css/);
  assert.doesNotMatch(indexHtml, /main-entry\.js/);
});

test('excalidraw build references the lazy Mermaid-to-Excalidraw converter', async () => {
  const excalidrawHtml = await readFile(resolve(clientDistDir, 'excalidraw-editor.html'), 'utf8');
  const excalidrawJsPath = extractAssetPath(
    excalidrawHtml,
    /src="\.\/(assets\/[^"]+\.js)"/,
    'Excalidraw script',
  );
  const excalidrawBundle = await readFile(resolve(clientDistDir, excalidrawJsPath), 'utf8');
  const excalidrawCssPath = extractAssetPath(
    excalidrawHtml,
    /href="\.\/(assets\/excalidrawEditor-[^"]+\.css)"/,
    'Excalidraw stylesheet',
  );

  await access(resolve(clientDistDir, excalidrawCssPath), fsConstants.R_OK);
  assert.match(excalidrawHtml, /src="\.\/app-config\.js"/);
  assert.match(excalidrawHtml, /rel="modulepreload"[^>]+excalidraw-runtime-/);
  assert.doesNotMatch(excalidrawHtml, /(?:comment-markdown-renderer|markdown-it|markdown-math)-/);
  assert.doesNotMatch(excalidrawHtml, /excalidraw-editor-entry\.js/);
  assert.doesNotMatch(excalidrawBundle, /excalidraw-mermaid-stub/i);
  // Chunk filenames follow the bundler's output naming (previously mermaid.core-*.js,
  // now a dist-*.js re-export), so resolve the lazy import instead of matching a name.
  const preloadedJsPaths = [...new Set(
    [...excalidrawHtml.matchAll(/<link rel="modulepreload"[^>]*href="\.\/(assets\/[^"]+\.js)"/gu)]
      .map((match) => match[1]),
  )];
  const preloadedBundles = await Promise.all(
    preloadedJsPaths.map((assetPath) => readFile(resolve(clientDistDir, assetPath), 'utf8')),
  );
  const lazyChunkNames = new Set(
    preloadedBundles.flatMap((content) => [...content.matchAll(/import\(\s*[`'"]\.\/([^`'"]+\.js)[`'"]/gu)]
      .map((match) => match[1])),
  );
  assert.ok(
    [...lazyChunkNames].every((fileName) => !/excalidraw-mermaid-stub/iu.test(fileName)),
    'expected no excalidraw-mermaid-stub among lazy excalidraw chunks',
  );
  const converterChunks = [];
  for (const fileName of lazyChunkNames) {
    const content = await readFile(resolve(clientDistDir, 'assets', fileName), 'utf8');
    if (/parseMermaidToExcalidraw/u.test(content)) {
      converterChunks.push(fileName);
    }
  }
  assert.ok(
    converterChunks.length > 0,
    'expected excalidraw build to lazily reference the Mermaid-to-Excalidraw converter',
  );
});

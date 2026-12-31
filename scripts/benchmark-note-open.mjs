// npm run bench:note-open runs CollabMD alone. Pass a note directly to this
// script after building to compare both apps in headed mode.
// Both apps use the same disposable vault. Never attach to a running user profile.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { chromium } from '@playwright/test';

import { loadConfig } from '../src/server/config/env.js';
import { createAppServer } from '../src/server/create-app-server.js';

const viewport = { width: 1280, height: 800 };
const executable = process.env.OBSIDIAN_EXECUTABLE || '/Applications/Obsidian.app/Contents/MacOS/Obsidian';
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { 'collabmd-only': { type: 'boolean', default: false } },
});
const collabmdOnly = values['collabmd-only'];
const notePath = positionals[0] ?? (collabmdOnly ? 'test-vault/README.md' : null);
if (!notePath || positionals.length > 1) throw Error('Pass one local Markdown note to benchmark');
const note = await readFile(notePath, 'utf8');
if (!note.trim()) throw Error('Benchmark requires a nonempty note');
const root = await mkdtemp(join(tmpdir(), 'collabmd-bench-'));
const id = randomBytes(8).toString('hex');
const vaultDir = join(root, `bench-${id}`);
const profile = join(root, 'profile');

async function measure(page, obsidian, fromNote) {
  const file = obsidian ? '.nav-file-title' : '#fileTree .file-tree-file';
  const selector = obsidian ? '.workspace-leaf.mod-active .markdown-source-view .cm-content' : '.cm-content';
  const samples = [];
  const warmups = 3;
  const opens = 30;
  for (let i = 0; i < warmups + opens; i++) {
    if (fromNote) {
      await page.locator(`${file}[data-path="Sample0.md"]`).click();
      await page.locator(selector).filter({ hasText: 'Sample 0' }).waitFor();
    } else {
      await page.evaluate(async (native) => {
        if (native) await globalThis.app.workspace.getLeaf(false).setViewState({ type: 'empty', active: true });
        else globalThis.location.hash = '';
      }, obsidian);
      const empty = obsidian ? '.workspace-leaf.mod-active .empty-state' : '#emptyState';
      await page.locator(empty).waitFor({ state: 'visible' });
    }
    await sleep(150);
    const sample = await page.evaluate(async ({ rowSelector, editorSelector, offset }) => {
      const { document, requestAnimationFrame } = globalThis;
      const row = document.querySelector(rowSelector);
      if (!row?.getClientRects().length) throw Error('Missing sidebar row');
      const previous = document.querySelector(editorSelector)?.textContent;
      const frame = () => new Promise(requestAnimationFrame);
      // Sample different points in the refresh cycle in the same order for each app.
      await frame();
      await new Promise((resolve) => setTimeout(resolve, offset));
      const start = performance.now();
      row.click();
      do {
        await frame();
        const editor = document.querySelector(editorSelector);
        if (editor?.isContentEditable && editor.textContent !== previous && editor.textContent.trim() && editor.getClientRects().length
          && !document.querySelector('#editorLoading')) return performance.now() - start;
      } while (performance.now() - start < 3000);
      throw Error('Timed out waiting for editable content');
    }, { rowSelector: `${file}[data-path="Benchmark.md"]`, editorSelector: selector, offset: i * 7 % 16 });
    if (i >= warmups) samples.push(sample);
  }
  samples.sort((a, b) => a - b);
  console.log(obsidian ? 'Obsidian' : 'CollabMD', {
    from: fromNote ? 'other note' : 'empty',
    opens: samples.length,
    medianMs: Number(((samples[opens / 2 - 1] + samples[opens / 2]) / 2).toFixed(2)),
    p90Ms: Number(samples[Math.ceil(0.9 * opens) - 1].toFixed(2)),
  });
}

async function benchmarkObsidian() {
  await mkdir(profile);
  await writeFile(join(profile, 'obsidian.json'), JSON.stringify({
    vaults: { [id]: { path: vaultDir, ts: Date.now(), open: true } },
  }));
  const child = spawn(executable, [
    `--user-data-dir=${profile}`, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
  ], { stdio: 'ignore' });
  await once(child, 'spawn');
  const exited = once(child, 'exit');
  try {
    const endpoint = join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 100 && child.exitCode === null; i++) {
      if (await readFile(endpoint, 'utf8').catch(() => '')) break;
      await sleep(100);
    }
    const [port, path] = (await readFile(endpoint, 'utf8')).split('\n');
    const browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${path}`);
    for (let i = 0; i < 100; i++) {
      for (const page of browser.contexts()[0].pages()) {
        if (!(await page.title()).includes(id)) continue;
        await page.waitForFunction(() => globalThis.app?.metadataCache.initialized && globalThis.app.workspace.layoutReady);
        await page.setViewportSize(viewport);
        await sleep(1000);
        await measure(page, true, false);
        await measure(page, true, true);
        return;
      }
      await sleep(100);
    }
    throw Error('Temporary Obsidian vault did not open');
  } finally {
    child.kill();
    await exited;
  }
}

async function benchmarkCollabMD() {
  const config = loadConfig({
    vaultDir,
    host: '127.0.0.1',
    fileWatcherEnabled: false,
    git: { enabled: false, remote: { repoUrl: '' } },
    hosted: { enabled: false },
    agentAccess: { enabled: false },
  });
  if (config.publicWsBaseUrl || config.vaults.some((vault) => vault.repoUrl)) {
    throw Error('The benchmark requires a local server without remote vaults or a public WebSocket URL');
  }
  const server = createAppServer({ ...config, port: 0 });
  const { port } = await server.listen();
  try {
    const browser = await chromium.launch({ headless: collabmdOnly });
    try {
      const page = await browser.newPage({ viewport });
      await page.addInitScript(() => localStorage.setItem('collabmd-user-name', 'Benchmark'));
      await page.goto(`http://127.0.0.1:${port}${config.basePath}/#file=Benchmark.md`);
      await page.locator('.cm-content').first().waitFor();
      await sleep(1000);
      await measure(page, false, false);
      await measure(page, false, true);
    } finally {
      await browser.close();
    }
  } finally {
    await server.close();
  }
}

try {
  await mkdir(join(vaultDir, 'Archive'), { recursive: true });
  await writeFile(join(vaultDir, 'Benchmark.md'), note);
  // 12,078 notes with 4,234 top-level entries, including the collapsed folder.
  for (let i = 0; i < 12077; i++) {
    await writeFile(join(vaultDir, i < 4232 ? '' : 'Archive', `Sample${i}.md`), `# Sample ${i}\n`);
  }
  if (!collabmdOnly) await benchmarkObsidian();
  await benchmarkCollabMD();
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}

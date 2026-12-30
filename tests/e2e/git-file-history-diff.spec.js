import { execFile, spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { expect, test } from '@playwright/test';

import { seedStoredUserName } from './helpers/app-fixture.js';

const execFileAsync = promisify(execFile);
const projectRoot = resolve(import.meta.dirname, '../..');
const LONG_LINE = 'x'.repeat(400);

let serverProcess = null;
let baseURL = '';
let vaultDir = '';

async function runGit(args) {
  await execFileAsync('git', args, { cwd: vaultDir });
}

async function getAvailablePort() {
  return new Promise((resolvePort, rejectPort) => {
    const probe = createServer();
    probe.once('error', rejectPort);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolvePort(port));
    });
  });
}

async function waitForHealth(processHandle, output, timeoutMs = 120000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (processHandle.exitCode !== null) {
      throw new Error(`E2E server exited before becoming healthy.\n${output.join('')}`);
    }

    try {
      const response = await fetch(`${baseURL}/health`);
      if (response.ok) {
        return;
      }
    } catch {
      // The process may still be starting.
    }

    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }

  throw new Error(`Timed out waiting for E2E server at ${baseURL}.\n${output.join('')}`);
}

test.beforeAll(async () => {
  vaultDir = await mkdtemp(join(tmpdir(), 'collabmd-git-history-'));
  await writeFile(join(vaultDir, 'notes.md'), '# Notes\n\nShort line.\n');
  await runGit(['init', '-q', '-b', 'main']);
  await runGit(['config', 'user.email', 'e2e@example.com']);
  await runGit(['config', 'user.name', 'E2E User']);
  await runGit(['add', '.']);
  await runGit(['commit', '-qm', 'Initial notes']);
  await writeFile(join(vaultDir, 'notes.md'), `# Notes\n\nShort line.\n${LONG_LINE}\n`);
  await runGit(['commit', '-qam', 'Add long line']);

  const port = await getAvailablePort();
  baseURL = `http://127.0.0.1:${port}`;
  const output = [];
  serverProcess = spawn(process.execPath, [
    'bin/collabmd.js',
    '--no-tunnel',
    '--port',
    String(port),
    '--host',
    '127.0.0.1',
    vaultDir,
  ], {
    cwd: projectRoot,
    env: {
      ...process.env,
      COLLABMD_FILE_WATCHER_ENABLED: 'false',
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProcess.stdout.on('data', (chunk) => output.push(chunk.toString()));
  serverProcess.stderr.on('data', (chunk) => output.push(chunk.toString()));
  await waitForHealth(serverProcess, output);
});

test.afterAll(async () => {
  serverProcess?.kill();
  if (vaultDir) {
    await rm(vaultDir, { force: true, recursive: true });
  }
});

async function openFileHistoryWithLongLine(page) {
  await seedStoredUserName(page);
  await page.goto(`${baseURL}/#git-file-history=notes.md`);
  await expect(page.locator('#displayNameDialog')).toBeHidden();
  await page.locator('.file-history-item', { hasText: 'Add long line' }).click();
  await expect(page.locator('.file-history-diff-block .diff-line-content').first()).toBeVisible();
  // The deferred git stylesheet must be applied before layout is meaningful.
  await expect
    .poll(() => page.locator('.file-history-diff-block .diff-line-content')
      .first()
      .evaluate((element) => getComputedStyle(element).whiteSpace))
    .toContain('pre-wrap');
}

function lineMetrics(element) {
  return element.evaluate((node) => {
    const row = node.closest('.diff-line, .diff-split-row');
    const body = node.closest('.file-history-detail-body');
    return {
      whiteSpace: getComputedStyle(node).whiteSpace,
      rowHeight: row ? row.getBoundingClientRect().height : 0,
      bodyScrollWidth: body.scrollWidth,
      bodyClientWidth: body.clientWidth,
    };
  });
}

test('file history unified diffs wrap long lines inside the panel', async ({ page }) => {
  await openFileHistoryWithLongLine(page);

  const longLine = page.locator('.file-history-diff-block .diff-line-content', { hasText: LONG_LINE }).first();
  const metrics = await lineMetrics(longLine);
  expect(metrics.whiteSpace).toContain('pre-wrap');
  // A 400-character line cannot fit the pane on one 20px line; wrapped it is taller.
  expect(metrics.rowHeight).toBeGreaterThan(40);
  expect(metrics.bodyScrollWidth).toBeLessThanOrEqual(metrics.bodyClientWidth + 1);
});

test('file history split diffs keep both panes inside the panel', async ({ page }) => {
  await openFileHistoryWithLongLine(page);
  await page.locator('[data-diff-mode="split"]').click();
  await expect(page.locator('.file-history-diff-block .diff-split-row').first()).toBeVisible();

  const geometry = await page.locator('.file-history-diff-block .diff-split-row', { hasText: LONG_LINE })
    .first()
    .evaluate((row) => {
      const body = row.closest('.file-history-detail-body');
      const [left, right] = [...row.children].map((cell) => cell.getBoundingClientRect());
      return {
        bodyRight: body.getBoundingClientRect().right,
        bodyScrollWidth: body.scrollWidth,
        bodyClientWidth: body.clientWidth,
        leftRight: left.right,
        leftWidth: left.width,
        rowWidth: row.getBoundingClientRect().width,
        rightLeft: right.left,
        rightRight: right.right,
        rightHeight: right.height,
      };
    });

  // No horizontal overflow: the row (and both panes) fit the visible detail body.
  expect(geometry.bodyScrollWidth).toBeLessThanOrEqual(geometry.bodyClientWidth + 1);
  expect(Math.round(geometry.rowWidth)).toBeLessThanOrEqual(geometry.bodyClientWidth + 1);
  expect(geometry.rightRight).toBeLessThanOrEqual(geometry.bodyRight + 1);
  // Both panes are visible side by side at roughly half the width each.
  expect(geometry.leftRight).toBeLessThanOrEqual(geometry.rightLeft + 1);
  expect(geometry.leftWidth).toBeGreaterThan(0);
  // The long line wraps inside its pane instead of forcing the row wide.
  expect(geometry.rightHeight).toBeGreaterThan(40);
});

test('file history diffs scroll inside the file body with Wrap off', async ({ page }) => {
  await openFileHistoryWithLongLine(page);
  await page.locator('#diffWrapToggle').setChecked(false);

  const metrics = await page.evaluate(() => {
    const pane = document.querySelector('.file-history-diff-block .diff-unified-pane');
    const body = document.querySelector('.file-history-detail-body');
    pane.scrollLeft = 250;
    return {
      overflowX: Math.round(pane.scrollWidth - pane.clientWidth),
      scrolledTo: Math.round(pane.scrollLeft),
      bodyOverflowX: Math.round(body.scrollWidth - body.clientWidth),
    };
  });

  expect(metrics.overflowX).toBeGreaterThan(1000);
  expect(metrics.scrolledTo).toBeGreaterThanOrEqual(200);
  // The block itself stays inside the content column; only its body scrolls.
  expect(metrics.bodyOverflowX).toBeLessThanOrEqual(1);
});

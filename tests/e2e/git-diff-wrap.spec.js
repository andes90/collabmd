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
let commitHash = '';

async function runGit(args) {
  const { stdout } = await execFileAsync('git', args, { cwd: vaultDir });
  return stdout.trim();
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
  vaultDir = await mkdtemp(join(tmpdir(), 'collabmd-diff-wrap-'));
  await writeFile(join(vaultDir, 'notes.md'), '# Notes\n\nShort line.\n');
  await runGit(['init', '-q', '-b', 'main']);
  await runGit(['config', 'user.email', 'e2e@example.com']);
  await runGit(['config', 'user.name', 'E2E User']);
  await runGit(['add', '.']);
  await runGit(['commit', '-qm', 'Initial notes']);
  await writeFile(join(vaultDir, 'notes.md'), `# Notes\n\nShort line.\n${LONG_LINE}\n`);
  await runGit(['commit', '-qam', 'Add long line']);
  commitHash = await runGit(['rev-parse', 'HEAD']);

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

async function openCommitDiff(page) {
  await seedStoredUserName(page);
  await page.goto(`${baseURL}/#git-commit=${commitHash}`);
  await expect(page.locator('#displayNameDialog')).toBeHidden();
  await expect(page.locator('.diff-line-content').first()).toBeVisible();
  // The deferred git stylesheet must be applied before layout is meaningful.
  await expect
    .poll(() => page.evaluate(() => (
      getComputedStyle(document.querySelector('.diff-line-content')).whiteSpace
    )))
    .toBeTruthy();
}

test('commit diffs wrap long lines by default with the Wrap box ticked', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1280 });
  await openCommitDiff(page);

  await expect(page.locator('#diffWrapToggle')).toBeChecked();

  const metrics = await page.locator('.diff-line-content', { hasText: LONG_LINE }).first().evaluate((line) => ({
    rowHeight: line.getBoundingClientRect().height,
    scrollOverflowX: (() => {
      const scroll = document.getElementById('diffScroll');
      return scroll.scrollWidth - scroll.clientWidth;
    })(),
    whiteSpace: getComputedStyle(line).whiteSpace,
  }));

  expect(metrics.whiteSpace).toContain('pre-wrap');
  // A 400-character line cannot fit the pane on one 20px line; wrapped it is taller.
  expect(metrics.rowHeight).toBeGreaterThan(40);
  expect(metrics.scrollOverflowX).toBeLessThanOrEqual(1);
});

test('unticking Wrap restores single-line diffs and the choice persists', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1280 });
  await openCommitDiff(page);

  await page.locator('#diffWrapToggle').setChecked(false);
  await expect(page.locator('html')).toHaveAttribute('data-diff-wrap', 'off');

  const metrics = await page.locator('.diff-line-content', { hasText: LONG_LINE }).first().evaluate((line) => ({
    rowHeight: line.getBoundingClientRect().height,
    whiteSpace: getComputedStyle(line).whiteSpace,
  }));
  expect(metrics.whiteSpace).toBe('pre');
  expect(metrics.rowHeight).toBeLessThanOrEqual(25);

  await page.reload();
  await expect(page.locator('#diffWrapToggle')).not.toBeChecked();
  await expect(page.locator('html')).toHaveAttribute('data-diff-wrap', 'off');
});

test('unticking Wrap scrolls only the file body on phones', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await openCommitDiff(page);

  await page.locator('#diffWrapToggle').setChecked(false);
  await expect(page.locator('html')).toHaveAttribute('data-diff-wrap', 'off');

  const metrics = await page.evaluate(() => {
    const pane = document.querySelector('.diff-unified-pane');
    const windowScroll = document.getElementById('diffScroll');
    pane.scrollLeft = 250;
    return {
      overflowX: Math.round(pane.scrollWidth - pane.clientWidth),
      scrolledTo: Math.round(pane.scrollLeft),
      windowOverflowX: Math.round(windowScroll.scrollWidth - windowScroll.clientWidth),
    };
  });

  // The file body scrolls sideways instead of hiding behind a clipped card,
  // while the diff window itself stays put.
  expect(metrics.overflowX).toBeGreaterThan(1000);
  expect(metrics.scrolledTo).toBeGreaterThanOrEqual(200);
  expect(metrics.windowOverflowX).toBeLessThanOrEqual(1);
});

test('unticking Wrap keeps split panes aligned and sized to their own side', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await openCommitDiff(page);

  await page.locator('#diffWrapToggle').setChecked(false);
  await page.locator('.diff-mode-btn[data-diff-mode=split]').click();
  await expect(page.locator('.diff-split-line').first()).toBeVisible();

  const geometry = await page.evaluate(() => {
    const pane = document.querySelector('.diff-split-pane');
    const widths = [...document.querySelectorAll('.diff-split-row')].map((row) => [
      ...row.querySelectorAll('.diff-split-line'),
    ].map((side) => Math.round(side.getBoundingClientRect().width)));
    const windowScroll = document.getElementById('diffScroll');
    return {
      leftLanes: [...new Set(widths.map(([left]) => left))],
      rightLanes: [...new Set(widths.map(([, right]) => right))],
      overflowX: Math.round(pane.scrollWidth - pane.clientWidth),
      windowOverflowX: Math.round(windowScroll.scrollWidth - windowScroll.clientWidth),
    };
  });

  // Every row splits at the same x, so panes stay columns instead of stair-steps.
  expect(geometry.leftLanes).toHaveLength(1);
  expect(geometry.rightLanes).toHaveLength(1);
  expect(geometry.overflowX).toBeGreaterThan(1000);
  expect(geometry.windowOverflowX).toBeLessThanOrEqual(1);
  // The busy side takes the width: the added 400-character line dwarfs the
  // short context lines it shares a lane with, so the lanes must not match.
  expect(geometry.rightLanes[0] / geometry.leftLanes[0]).toBeGreaterThan(3);
});

test('narrow panes move the changed-files list above the diff', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await openCommitDiff(page);

  const geometry = await page.evaluate(() => {
    const index = document.querySelector('.diff-commit-index');
    const main = document.querySelector('.diff-commit-main');
    const list = document.querySelector('.diff-commit-index-list');
    return {
      indexBottom: index.getBoundingClientRect().bottom,
      mainTop: main.getBoundingClientRect().top,
      listDirection: getComputedStyle(list).flexDirection,
    };
  });

  expect(geometry.listDirection).toBe('row');
  expect(geometry.indexBottom).toBeLessThanOrEqual(geometry.mainTop + 1);
});

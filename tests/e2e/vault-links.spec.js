import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, test, expect } from '@playwright/test';
import { createAppServer } from '../../src/server/create-app-server.js';
import { startTestServer } from '../node/helpers/test-server.js';

test('a fresh page retries a stalled WebSocket upgrade while showing the read-only file', async ({ page }) => {
  const app = await startTestServer();
  const { httpServer } = app.server;
  const [upgrade] = httpServer.listeners('upgrade');
  let stalled;
  httpServer.off('upgrade', upgrade);
  httpServer.on('upgrade', (req, socket, head) => {
    if (!stalled && req.url.endsWith('/test.md')) {
      stalled = socket;
      return;
    }
    return upgrade(req, socket, head);
  });
  try {
    await page.clock.install();
    await page.addInitScript(() => localStorage.setItem('collabmd-user-name', 'Joining'));
    await page.goto(`${app.appBaseUrl}/#file=test.md`);
    await expect(page.locator('.cm-content')).toContainText('Hello from test vault');
    await expect(page.locator('#userCount')).toHaveText('Connecting...');
    await page.clock.fastForward(16_000);
    await expect(page.locator('#userCount')).toHaveText('1 online', { timeout: 5000 });
    await expect(page.locator('#editorContainer')).toHaveAttribute('data-editor-mode', 'collaborative');
  } finally {
    stalled?.destroy();
    await page.goto('about:blank');
    await app.close();
  }
});

test('presence and live editing recover after a server restart when a new client joins', async ({ page, browser }) => {
  const app = await startTestServer();
  const peer = await browser.newPage();
  let restarted;
  try {
    await app.server.workspaceMutationCoordinator.writeEditableContent({ path: 'removed.md', content: 'Before' });
    const url = `${app.appBaseUrl}/#file=test.md`;
    await page.addInitScript(() => localStorage.setItem('collabmd-user-name', 'Returning'));
    await peer.addInitScript(() => localStorage.setItem('collabmd-user-name', 'Joining'));
    await page.goto(url);
    await expect(page.locator('#userCount')).toHaveText('1 online');
    await expect(page.locator('#previewContent')).toContainText('Hello from test vault');
    await expect(page.locator('#fileTree')).toContainText('removed');
    await app.server.close();
    await expect(page.locator('#userCount')).not.toHaveText('1 online');
    await unlink(join(app.vaultDir, 'removed.md'));
    restarted = createAppServer({ ...app.server.config, port: app.port });
    await restarted.listen();
    await peer.goto(url);
    await expect(peer.locator('#previewContent')).toContainText('Hello from test vault');
    await expect(page.locator('#userCount')).toHaveText('2 online');
    await expect(peer.locator('#userCount')).toHaveText('2 online');
    await expect(page.locator('#fileTree')).not.toContainText('removed');
    await expect(peer.locator('#fileTree')).not.toContainText('removed');
    await peer.locator('.cm-content').first().press('Control+End');
    await peer.keyboard.type('Synced after restart');
    await expect(page.locator('#previewContent')).toContainText('Synced after restart');
  } finally {
    await page.goto('about:blank');
    await peer.close();
    await restarted?.close();
    await app.close();
  }
});

test('startup applies the saved theme and loading surface before the app module runs', async ({ page }) => {
  const server = await startTestServer();
  try {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.addInitScript(() => localStorage.setItem('collabmd-theme', 'light'));
    await page.route('**/assets/*.js', (route) => route.abort());
    await page.goto(`${server.appBaseUrl}/`);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.getByRole('status')).toHaveText('Opening workspace…');
    await expect(page.locator('#appShell')).toBeHidden();
    await page.emulateMedia({ colorScheme: 'light' });
    await page.addInitScript(() => {
      Storage.prototype.getItem = () => { throw new Error('Storage blocked'); };
    });
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.getByRole('status')).toBeVisible();
  } finally {
    await page.goto('about:blank');
    await server.close();
  }
});

test('opens the workspace and renders distinct task labels over plain HTTP on a network hostname', async () => {
  const server = await startTestServer({
    vaults: [{ id: 'primary', seed: '# Test\n\n- [ ] A task\n- [ ] Another task\n' }],
  });
  const url = new URL(`${server.appBaseUrl}/#file=test.md`);
  url.hostname = 'collabmd.test';
  let browser;
  try {
    browser = await chromium.launch({
      args: ['--host-resolver-rules=MAP collabmd.test 127.0.0.1', '--no-proxy-server'],
    });
    const page = await browser.newPage();
    await page.addInitScript(() => localStorage.setItem('collabmd-user-name', 'HTTP tester'));
    await page.goto(url.href);
    expect(await page.evaluate(() => isSecureContext)).toBe(false);
    expect(await page.evaluate(() => typeof crypto.randomUUID)).toBe('undefined');
    await expect(page.locator('#workspaceLoading')).toHaveCount(0);
    const preview = page.locator('#previewContent');
    await expect(preview.getByRole('checkbox', { name: 'A task', exact: true })).toBeVisible();
    await expect(preview.getByRole('checkbox', { name: 'Another task', exact: true })).toBeVisible();
  } finally {
    await browser?.close();
    await server.close();
  }
});

test('vault navigation stays available while a document waits for realtime sync', async ({ page }) => {
  const server = await startTestServer({ vaults: [{ id: 'alpha' }, { id: 'beta' }] });
  try {
    await page.addInitScript(() => localStorage.setItem('collabmd-user-name', 'Offline tester'));
    await page.routeWebSocket(/\/ws\/v\/alpha\/test\.md/, () => {});
    await page.goto(`${server.appBaseUrl}/?vault=alpha#file=test.md`);
    await expect(page.locator('.cm-content')).toContainText('alpha');
    await expect(page.locator('#workspaceLoading')).toHaveCount(0);
    await page.locator('.vault-switcher-button').click();
    await page.getByRole('menuitem', { name: 'beta', exact: true }).click();
    await expect(page.locator('.cm-content')).toContainText('beta');
  } finally {
    await page.goto('about:blank');
    await server.close();
  }
});

test('optional vault dashboard searches names, preserves light theme, and bypasses direct links', async ({ page }) => {
  const server = await startTestServer({
    basePath: '/docs',
    vaultDashboard: true,
    vaults: [{ id: 'alpha', name: 'Cool project', seed: '# Alpha note\n' }, { id: 'beta', name: 'Team notes', seed: '# Beta note\n' }],
  });
  const connections = [];
  page.on('websocket', (socket) => connections.push(socket.url()));
  try {
    await page.addInitScript(() => {
      localStorage.setItem('collabmd-theme', 'light');
      localStorage.setItem('collabmd-user-name', 'Vault tester');
      localStorage.setItem('collabmd.activeVault', 'beta');
    });
    await page.goto(`${server.appBaseUrl}/`);
    await expect(page.getByRole('heading', { name: 'Choose a vault' })).toBeVisible();
    await expect.poll(() => page.locator('.vault-dashboard-header .sidebar-brand img').evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    expect(connections).toEqual([]);
    await expect(page.locator('#appShell')).toBeHidden();
    const input = page.getByRole('searchbox', { name: 'Find a vault' });
    await input.fill('missing');
    await expect(page.getByText('No matching vaults.')).toBeVisible();
    await input.fill('clprj');
    await expect(page.getByRole('link', { name: 'Cool project' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Team notes' })).toBeHidden();
    await input.press('Enter');
    await expect(page).toHaveURL(`${server.appBaseUrl}/?vault=alpha`);
    await expect(page.locator('#workspaceLoading')).toHaveCount(0);
    await expect(page.locator('.vault-switcher-name')).toHaveText('Cool project');
    await page.goto(`${server.appBaseUrl}/?vault=beta&file=test.md`);
    await expect(page.locator('.cm-content')).toContainText('Beta note');
    await page.locator('.vault-switcher-button').click();
    const filter = page.getByRole('searchbox', { name: 'Filter vaults…' });
    await filter.fill('clprj');
    await expect(page.getByRole('menuitem', { name: 'Team notes' })).toBeHidden();
    await filter.press('Enter');
    await expect(page.locator('.cm-content')).toContainText('Alpha note');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page).toHaveURL(`${server.appBaseUrl}/?vault=alpha#file=test.md`);
    await page.goto(`${server.appBaseUrl}/`);
    await expect(page.getByRole('heading', { name: 'Choose a vault' })).toBeVisible();
  } finally {
    await page.goto('about:blank');
    await server.close();
  }
});

test('mobile vault popup searches IDs and restores focus on Escape', async ({ page }) => {
  const server = await startTestServer({
    vaults: [{ id: 'alpha', name: 'Cool project' }, { id: 'beta', name: 'Team notes' }],
  });
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => localStorage.setItem('collabmd-user-name', 'Mobile tester'));
    await page.goto(`${server.appBaseUrl}/?vault=alpha`);
    await expect(page.locator('#workspaceLoading')).toHaveCount(0);
    if (!await page.locator('.vault-switcher-button').isVisible()) {
      await page.locator('#sidebarToggle').click();
    }
    const switcher = page.getByRole('button', { name: 'Switch vault (current: Cool project)', exact: true });
    const picker = page.getByRole('dialog', { name: 'Switch vault', exact: true });
    const filter = picker.getByRole('searchbox', { name: 'Filter vaults…' });
    await switcher.click();
    await expect(picker.getByRole('button', { name: 'Cool project', exact: true })).toBeVisible();
    await filter.fill('bt');
    await expect(picker.getByRole('button', { name: 'Cool project', exact: true })).toBeHidden();
    await expect(picker.getByRole('button', { name: 'Team notes', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
    await expect(switcher).toBeFocused();
    await switcher.click();
    await filter.fill('beta');
    await filter.press('Enter');
    await expect(page).toHaveURL(`${server.appBaseUrl}/?vault=beta`);
    await expect(page.locator('#workspaceLoading')).toHaveCount(0);
  } finally {
    await page.goto('about:blank');
    await server.close();
  }
});

test('vault URLs, copied file links, and switching preserve the requested vault', async ({ browser }) => {
  const server = await startTestServer({
    basePath: '/docs',
    vaults: [{ id: 'alpha', seed: '# Alpha note\n' }, { id: 'beta', seed: '# Beta note\n' }],
  });
  const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  const recipientContext = await browser.newContext();
  try {
    await recipientContext.addInitScript(() => {
      localStorage.setItem('collabmd-user-name', 'Recipient');
      localStorage.setItem('collabmd.activeVault', 'alpha');
    });
    await context.addInitScript(() => {
      localStorage.setItem('collabmd-user-name', 'Link tester');
      window.testWebMcpTools = [];
      Object.defineProperty(document, 'modelContext', {
        value: { registerTool: (tool) => { window.testWebMcpTools.push(tool.name); } },
      });
      localStorage.setItem('collabmd.activeVault', 'alpha');
    });
    const page = await context.newPage();
    await page.goto(`${server.appBaseUrl}/?vault=beta&file=test.md`);
    await expect(page.locator('.cm-content')).toContainText('Beta note');
    await expect(page).toHaveURL(`${server.appBaseUrl}/?vault=beta#file=test.md`);
    expect(await page.evaluate(() => window.testWebMcpTools)).toEqual([]);
    await page.locator('.file-tree-item[data-path="test.md"]').click({ button: 'right' });
    await page.getByText('Copy as URL', { exact: true }).click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toBe(`${server.appBaseUrl}/?vault=beta#file=test.md`);
    await page.evaluate(() => {
      window.testClipboard = navigator.clipboard;
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    });
    await page.locator('.file-tree-item[data-path="test.md"]').click({ button: 'right' });
    await page.getByText('Copy as URL', { exact: true }).click();
    expect(await page.evaluate(() => window.testClipboard.readText())).toBe(copied);
    await expect(page.locator('.clipboard-fallback')).toHaveCount(0);
    const recipient = await recipientContext.newPage();
    await recipient.goto(copied);
    await expect(recipient.locator('.cm-content')).toContainText('Beta note');
    await page.locator('.vault-switcher-button').click();
    await page.getByRole('menuitem', { name: 'alpha', exact: true }).click();
    await expect(page.locator('.cm-content')).toContainText('Alpha note');
    await expect(page).toHaveURL(`${server.appBaseUrl}/?vault=alpha#file=test.md`);
    await expect.poll(() => page.evaluate(() => window.testWebMcpTools)).toContain('collabmd_read_document');
    await recipient.reload();
    await expect(recipient.locator('.cm-content')).toContainText('Beta note');
  } finally {
    await recipientContext.close();
    await context.close();
    await server.close();
  }
});

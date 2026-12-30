import { afterEach, expect, it, vi } from 'vitest';

import { GitPanelController } from '../../src/client/presentation/git-panel-controller.js';

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function createPanel() {
  document.body.innerHTML = '<div id="gitPanel"></div>';
  const file = { code: 'M', path: 'one.md', scope: 'working-tree', status: 'modified' };
  const client = {
    readStatus: vi.fn(async () => ({
      isGitRepo: true,
      sections: [{ files: [{ ...file }], key: 'working-tree', label: 'Changes' }],
      summary: { changedFiles: 1, workingTree: 1 },
    })),
    readPullBackups: vi.fn(async () => ({ backups: [] })),
  };
  const onRepoChange = vi.fn();
  const controller = new GitPanelController({ gitApiClient: client, onRepoChange });
  return { client, controller, file, onRepoChange };
}

it('keeps focus across identical Git polls and refreshes the same data after a disconnect', async () => {
  const { client, controller, onRepoChange } = createPanel();
  await controller.refresh();
  const button = document.querySelector('.git-file-item');
  button.focus();
  await controller.refresh();
  expect(document.activeElement).toBe(button);
  expect(onRepoChange).toHaveBeenCalledTimes(2);

  vi.spyOn(console, 'error').mockImplementation(() => {});
  client.readStatus.mockRejectedValueOnce(new Error('offline'));
  await controller.refresh();
  expect(document.querySelector('[role="alert"]')).toBeTruthy();
  await controller.refresh();
  expect(document.querySelector('.git-file-item').dataset.gitPath).toBe('one.md');
});

it('keeps selection changes made during a poll and renders new backups and files', async () => {
  const { client, controller, file } = createPanel();
  await controller.refresh();
  const pending = Promise.withResolvers();
  client.readPullBackups.mockReturnValueOnce(pending.promise);
  const refresh = controller.refresh();
  await Promise.resolve();
  controller.setSelection(file);
  expect(document.querySelector('.git-file-item.active')?.dataset.gitPath).toBe('one.md');
  pending.resolve({ backups: [{ id: 'backup-id' }] });
  await refresh;
  expect(document.querySelector('[data-git-pull-backup-id]')).toBeTruthy();
  expect(document.querySelector('.git-file-item.active')?.dataset.gitPath).toBe('one.md');

  file.path = 'two.md';
  await controller.refresh();
  expect(document.querySelector('[data-git-pull-backup-id]')).toBeNull();
  expect(document.querySelector('.git-file-item').dataset.gitPath).toBe('two.md');
  expect(document.querySelector('.git-file-item.active')).toBeNull();
});

it('updates local controls and returns from History even with unchanged Git status', async () => {
  const { controller, file } = createPanel();
  await controller.refresh();
  controller.toggleSection('working-tree');
  expect(document.querySelector('.git-file-list').classList.contains('hidden')).toBe(true);
  controller.toggleSection('working-tree');
  const stageButton = () => document.querySelector('[data-git-file-action="stage"]');
  const staging = controller.handleFileAction('stage', file.path, file.scope);
  expect(stageButton().disabled).toBe(true);
  await staging;
  expect(stageButton().disabled).toBe(false);
  await controller.setMode('history');
  expect(stageButton()).toBeNull();
  await controller.setMode('changes');
  expect(stageButton()).toBeTruthy();
});

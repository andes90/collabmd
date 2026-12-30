import { afterEach, expect, it, vi } from 'vitest';

import { CommentOverviewController } from '../../src/client/presentation/comment-overview-controller.js';

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function setup() {
  const panel = document.createElement('section');
  document.body.appendChild(panel);
  const onOverviewChange = vi.fn();
  const onThreadSelect = vi.fn();
  const readCommentOverview = vi.fn();
  const controller = new CommentOverviewController({
    onOverviewChange,
    onThreadSelect,
    panelElement: panel,
    vaultApiClient: { readCommentOverview },
  });
  return { controller, onOverviewChange, onThreadSelect, panel, readCommentOverview };
}

function overview(generatedAt, id = 'first') {
  return {
    files: [{ filePath: 'note.md', threads: [{ id, anchor: { startLine: 1, endLine: 1 } }], threadCount: 1 }],
    generatedAt,
    totalThreadCount: 1,
  };
}

it('keeps focus across in-flight and identical refreshes while publishing fresh counts', async () => {
  const { controller, onOverviewChange, onThreadSelect, panel, readCommentOverview } = setup();
  controller.setOverview(overview(1));
  const button = panel.querySelector('button');
  button.focus();
  const pending = Promise.withResolvers();
  readCommentOverview.mockReturnValueOnce(pending.promise);
  const refresh = controller.refresh();
  expect(document.activeElement).toBe(button);
  pending.resolve(overview(2));
  await refresh;
  expect(document.activeElement).toBe(button);
  expect(onOverviewChange).toHaveBeenLastCalledWith(overview(2), { threadCounts: new Map([['note.md', 1]]) });

  controller.setOverview(overview(3, 'second'));
  panel.querySelector('button').click();
  expect(onThreadSelect).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'second' }));
});

it('renders hidden updates when shown and restores unchanged threads after errors or empty states', async () => {
  const { controller, panel, readCommentOverview } = setup();
  panel.classList.add('hidden');
  controller.setOverview(overview(1));
  expect(panel.children).toHaveLength(0);
  panel.classList.remove('hidden');
  controller.render();
  expect(panel.querySelector('button')).toBeTruthy();

  vi.spyOn(console, 'error').mockImplementation(() => {});
  readCommentOverview.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(overview(2));
  await controller.refresh();
  expect(panel.querySelector('[role="alert"]')).toBeTruthy();
  await controller.refresh();
  expect(panel.querySelector('button')).toBeTruthy();

  controller.setOverview({ files: [] });
  expect(panel.querySelector('button')).toBeNull();
  const refresh = controller.refresh();
  expect(panel.querySelector('[role="status"]')).toBeTruthy();
  await refresh;
  expect(panel.querySelector('button')).toBeTruthy();
});

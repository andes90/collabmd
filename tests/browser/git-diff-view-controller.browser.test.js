import { describe, expect, it } from 'vitest';

import { GitDiffViewController } from '../../src/client/presentation/git-diff-view-controller.js';

describe('GitDiffViewController draw.io summaries', () => {
  it('parses XML cells without treating attribute content as markup', () => {
    const controller = new GitDiffViewController();
    const before = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1"/><mxCell id="shape-1" value="Before > After"/></root></mxGraphModel>';
    const after = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1"/><mxCell id="shape-1" value="Updated > After"/><mxCell id="shape-2" value="New"/></root></mxGraphModel>';
    const markup = controller.renderDrawioDiff({
      drawioAfterSource: after,
      drawioBeforeSource: before,
      fileKind: 'drawio',
      path: 'test.drawio',
      status: 'modified',
    });

    expect(markup).toContain('+1');
    expect(markup).toContain('~1');
  });
});

describe('GitDiffViewController stacked commit selection', () => {
  it('expands one file in place and respects layout changes while another is loading', async ({ onTestFinished }) => {
    const pending = Promise.withResolvers();
    const files = ['a.md', 'b.md', 'c.md'].map((path) => ({ path, status: 'modified' }));
    const detail = (path) => ({ files: [{
      path,
      hunks: [{ header: '@@ -0,0 +1 @@', lines: [{ type: 'addition', newLine: 1, content: '<input>' }] }],
    }] });
    const controller = new GitDiffViewController({
      gitApiClient: {
        readCommit: async ({ metaOnly, path }) => metaOnly ? { files } : path === 'c.md' ? pending.promise : detail(path),
      },
    });
    controller.content = document.createElement('div');
    document.body.append(controller.content);
    onTestFinished(() => controller.content.remove());
    await controller.openCommitDiff({ hash: 'abcd' });
    const [first, second] = controller.content.querySelectorAll('.diff-commit-section');
    const header = second.querySelector('button');
    header.focus();
    await controller.toggleFileSection('b.md');
    expect(document.activeElement).toBe(header);
    expect(first.isConnected).toBe(true);
    expect(second.querySelector('.diff-commit-section-body').textContent).toContain('<input>');
    expect(second.querySelector('input')).toBeNull();
    expect(controller.content.querySelector('[aria-current="true"]').dataset.diffIndexPath).toBe('b.md');
    expect(first.classList.contains('active')).toBe(false);

    await controller.toggleFileSection('b.md');
    expect(second.querySelector('.diff-section-chevron').classList.contains('collapsed')).toBe(true);
    expect(second.querySelector('.diff-commit-section-body').textContent).toBe('');
    await controller.handleIndexSelection('b.md');
    expect(second.querySelector('.diff-section-chevron').classList.contains('collapsed')).toBe(false);
    expect(first.isConnected).toBe(true);

    const opening = controller.toggleFileSection('c.md');
    const switching = controller.setLayoutMode('focused');
    pending.resolve(detail('c.md'));
    await Promise.all([opening, switching]);
    expect(controller.content.querySelector('.diff-commit-shell-focused')).toBeTruthy();
    expect(controller.content.querySelector('.diff-commit-main').textContent).toContain('<input>');
  });

  it('tracks live section positions and preserves focus across scrolls', ({ onTestFinished }) => {
    const controller = new GitDiffViewController();
    const files = Array.from({ length: 128 }, (_, i) => ({ path: `doc-${i}.md`, status: 'added', hunks: [] }));
    controller.data = { files };
    controller.isActive = true;
    controller.source = 'commit';
    controller.layoutMode = 'stacked';
    controller.setActiveFilePath(files[0].path);
    controller.collapsedFiles = new Set(files.slice(1).map((file) => file.path));
    controller.scrollContainer = document.createElement('div');
    controller.content = document.createElement('div');
    controller.scrollContainer.append(controller.content);
    document.body.append(controller.scrollContainer);

    onTestFinished(() => controller.scrollContainer.remove());
    controller.scrollContainer.getBoundingClientRect = () => ({ top: 20 });
    let reads = 0;
    let scrollTop = 0;
    const render = () => {
      controller.render();
      const sections = controller.content.querySelectorAll('[data-diff-section-path]');
      sections.forEach((section, index) => {
        section.getBoundingClientRect = () => {
          reads++;
          return { top: 240 + index * 50 - scrollTop };
        };
      });
      return sections;
    };
    const select = (offset, index) => {
      scrollTop = offset;
      reads = 0;
      controller.handleScrollSelection();
      expect(reads).toBeLessThanOrEqual(7);
      expect(controller.getCurrentFile()).toBe(files[index]);
      expect(controller.activeFilePath).toBe(files[index].path);
      const active = controller.content.querySelectorAll('.diff-commit-section.active, .diff-index-item.active');
      expect(active).toHaveLength(2);
      expect(active[0].getAttribute('aria-current')).toBe('true');
      expect(active[0].dataset.diffIndexPath).toBe(files[index].path);
      expect(active[1].dataset.diffSectionPath).toBe(files[index].path);
    };
    const sections = render();
    const first = controller.content.querySelector('.diff-index-item');
    first.focus();
    select(0, 0);
    const last = 100 + 127 * 50;
    select(last, 127);
    expect(document.activeElement).toBe(first);
    expect(first.getAttribute('aria-current')).toBe('false');
    sections[127].getBoundingClientRect = () => ({ top: 141 });
    select(last, 126);
    select(0, 0);
    render();
    select(100 + 64 * 50, 64);
    controller.hide();
    expect(controller.scrollTargets).toBeNull();
  });
});

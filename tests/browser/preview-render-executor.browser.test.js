import { expect, it } from 'vitest';

import { PreviewRenderExecutor } from '../../src/client/application/preview-render-executor.js';
import { PreviewRenderer } from '../../src/client/application/preview-renderer.js';

it('keeps surrounding blocks for one prose edit and replaces them for wider changes', async () => {
  const previewElement = document.createElement('div');
  document.body.append(previewElement);
  const renderer = new PreviewRenderer({ previewElement });
  const render = async (text, version) => {
    renderer.pendingRenderVersion = version;
    await renderer.render(text, version);
    expect(renderer.readyRenderVersion).toBe(version);
  };
  try {
    const tasks = '\n\n- [ ] Review\n- [x] Publish';
    await render('# Title\n\nOld text' + tasks, 1);
    const heading = previewElement.querySelector('h1');
    const task = previewElement.querySelector('input');
    await render('# Title\n\nNew **text** <script>' + tasks, 2);
    expect(previewElement.querySelector('strong').textContent).toBe('text');
    expect(previewElement.querySelector('script')).toBeNull();
    expect(previewElement.querySelector('p').textContent).toBe('New text <script>');
    expect(previewElement.querySelector('h1')).toBe(heading);
    expect(previewElement.querySelector('input')).toBe(task);
    for (const input of previewElement.querySelectorAll('input')) {
      expect(document.getElementById(input.getAttribute('aria-labelledby'))).toBe(input.nextElementSibling);
    }
    await render('# Title\n\nOther text' + tasks.replace('Review', 'Updated'), 3);
    expect(previewElement.querySelector('p').textContent).toBe('Other text');
    expect(previewElement.querySelector('li').textContent.trim()).toBe('Updated');
    await render('# Title\n\n## New section' + tasks, 4);
    expect(previewElement.querySelector('h2').id).toBe('new-section');
    expect(previewElement.querySelector('p')).toBeNull();
  } finally {
    renderer.destroy();
    previewElement.remove();
  }
});

it('keeps wiki links current across worker reuse, superseded renders and restarts', async () => {
  const files = ['docs/Guide.md'];
  const executor = new PreviewRenderExecutor({ getFileList: () => files });
  const linked = async (version) => {
    const { html } = await executor.compile('[[Guide]]', version);
    return html.includes('class="wiki-link"');
  };
  try {
    expect(await linked(1)).toBe(true);
    expect(executor.worker).toBeTruthy();
    await executor.compile('Plain', 2);
    expect(await linked(3)).toBe(true);
    files[0] = 'docs/Renamed.md';
    const canceled = expect(linked(4)).rejects.toThrow('Superseded preview render');
    expect(await linked(5)).toBe(false);
    await canceled;
    files[0] = 'docs/Guide.md';
    expect(await linked(6)).toBe(true);
    executor.reset('Restart');
    expect(await linked(7)).toBe(true);
    files.length = 0;
    expect(await linked(8)).toBe(false);
    executor.reset('Fallback', { disable: true });
    files.push('Guide.md');
    expect(await linked(9)).toBe(true);
  } finally {
    executor.destroy();
  }
});

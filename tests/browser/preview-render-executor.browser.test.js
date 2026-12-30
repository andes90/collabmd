import { expect, it } from 'vitest';

import { PreviewRenderExecutor } from '../../src/client/application/preview-render-executor.js';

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

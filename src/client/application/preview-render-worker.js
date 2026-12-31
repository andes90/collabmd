import { compilePreviewDocument, createPreviewWikiLookup } from './preview-render-compiler.js';
import { createRandomUuid } from '../../domain/random-uuid.js';

let getWikiTargetIndex;
// Each preview owns its worker. Keep task label IDs unique across previews
// and stable across edits so unchanged lists have identical markup.
const taskIdPrefix = createRandomUuid().replaceAll('-', '');

self.onmessage = (event) => {
  const { cacheFileList, renderVersion, ...options } = event.data ?? {};
  try {
    if (cacheFileList) getWikiTargetIndex = createPreviewWikiLookup(options.fileList);
    const result = compilePreviewDocument({ ...options, getWikiTargetIndex, taskIdPrefix });
    self.postMessage({
      html: result.html,
      renderVersion,
      stats: result.stats,
    });
  } catch (error) {
    self.postMessage({
      error: error instanceof Error ? error.message : String(error),
      renderVersion,
    });
  }
};

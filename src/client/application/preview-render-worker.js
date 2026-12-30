import { compilePreviewDocument, createPreviewWikiLookup } from './preview-render-compiler.js';

let getWikiTargetIndex;

self.onmessage = (event) => {
  const { cacheFileList, renderVersion, ...options } = event.data ?? {};
  try {
    if (cacheFileList) getWikiTargetIndex = createPreviewWikiLookup(options.fileList);
    const result = compilePreviewDocument({ ...options, getWikiTargetIndex });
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

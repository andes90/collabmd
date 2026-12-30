
function createPreviewWorker() {
  return new Worker(new URL('./preview-render-worker.js', import.meta.url), { type: 'module' });
}

export class PreviewRenderExecutor {
  constructor({
    attachmentApiPath = '/api/attachment',
    compilePreviewDocumentLoader = () => import('./preview-render-compiler.js'),
    createWorkerFn = createPreviewWorker,
    getFileList,
    getSourceFilePath = null,
    getWikiLinkAutoCreate = null,
  } = {}) {
    this.attachmentApiPath = attachmentApiPath;
    this.compilePreviewDocumentLoader = compilePreviewDocumentLoader;
    this.createWorkerFn = createWorkerFn;
    this.getFileList = getFileList;
    this.getSourceFilePath = getSourceFilePath;
    this.getWikiLinkAutoCreate = getWikiLinkAutoCreate;
    this.worker = null;
    this.workerDisabled = false;
    this.workerFiles = null;
    this.workerJob = null;

    this.handleWorkerMessage = (event) => {
      if (!this.workerJob || event.data?.renderVersion !== this.workerJob.renderVersion) {
        return;
      }

      const job = this.workerJob;
      this.workerJob = null;

      if (event.data?.error) {
        job.reject(new Error(event.data.error));
        return;
      }

      job.resolve({
        html: event.data.html,
        stats: event.data.stats,
      });
    };

    this.handleWorkerError = (event) => {
      const error = new Error(event.message || 'Preview worker failed');
      if (this.workerJob) {
        this.workerJob.reject(error);
        this.workerJob = null;
      }

      this.reset('Preview worker failed', { disable: true });
    };
  }

  hasPendingJob() {
    return this.workerJob !== null;
  }


  ensureWorker() {
    if (this.workerDisabled) {
      return null;
    }

    if (this.worker) {
      return this.worker;
    }

    try {
      this.worker = this.createWorkerFn();
      this.worker.addEventListener('message', this.handleWorkerMessage);
      this.worker.addEventListener('error', this.handleWorkerError);
      return this.worker;
    } catch {
      this.workerDisabled = true;
      return null;
    }
  }

  async compile(markdownText, renderVersion, {
    frontmatterCollapsed = false,
    frontmatterInteractive = false,
    subpath = '',
  } = {}) {
    const options = {
      attachmentApiPath: this.attachmentApiPath,
      fileList: this.getFileList?.() ?? [],
      frontmatterCollapsed,
      frontmatterInteractive,
      markdownText,
      sourceFilePath: this.getSourceFilePath?.() ?? '',
      subpath,
      wikiLinkAutoCreate: this.getWikiLinkAutoCreate?.() ?? true,
    };
    // Single-use previews (one worker per Canvas card) should not retain a vault index.
    const reuseWorker = Boolean(this.worker);
    const worker = this.ensureWorker();

    if (worker) {
      if (this.workerJob) {
        // Reject the superseded job but keep the worker alive: the stale
        // result is ignored by renderVersion in handleWorkerMessage, and
        // respawning the worker per keystroke costs a module re-parse.
        this.cancelWorkerJob('Superseded preview render');
      }

      // Worker messages arrive in order, even when a render was superseded.
      // Compare a snapshot so in-place renames and changes in link priority count.
      const { fileList } = options;
      if (this.workerFiles?.length === fileList.length && this.workerFiles.every((file, i) => file === fileList[i])) {
        options.fileList = undefined;
      } else if (reuseWorker) {
        options.cacheFileList = true;
      }
      return new Promise((resolve, reject) => {
        this.workerJob = { reject, renderVersion, resolve };
        worker.postMessage({ ...options, renderVersion });
        if (options.cacheFileList) this.workerFiles = [...fileList];
      });
    }

    const { compilePreviewDocument } = await this.compilePreviewDocumentLoader();
    return compilePreviewDocument(options);
  }

  cancelWorkerJob(reason) {
    if (!this.workerJob) {
      return;
    }

    this.workerJob.reject(new Error(reason));
    this.workerJob = null;
  }

  reset(reason, { disable = false } = {}) {
    this.cancelWorkerJob(reason);
    this.workerFiles = null;

    if (this.worker) {
      this.worker.removeEventListener('message', this.handleWorkerMessage);
      this.worker.removeEventListener('error', this.handleWorkerError);
      this.worker.terminate();
      this.worker = null;
    }

    if (disable) {
      this.workerDisabled = true;
    }
  }

  destroy(reason = 'Preview renderer destroyed') {
    this.reset(reason);
  }
}

import {
  isBaseFilePath,
  isCanvasFilePath,
  isDrawioFilePath,
  isExcalidrawFilePath,
  isHtmlFilePath,
  isImageAttachmentFilePath,
  isMarkdownFilePath,
  isMermaidFilePath,
  isPdfFilePath,
  isPlantUmlFilePath,
  isStructurizrFilePath,
  supportsBacklinksForFilePath,
} from '../../domain/file-kind.js';

const BOOTSTRAP_READ_DELAY_MS = 40;
const BOOTSTRAP_RENDER_DELAY_MS = 150;

function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export class WorkspaceCoordinator {
  constructor(options = {}) {
    Object.assign(this, options);
    this.getVaultFileList = options.getVaultFileList ?? options.getFileList;
    this.getVimModeEnabled = options.getVimModeEnabled ?? (() => false);
    this.loadBootstrapContent = options.loadBootstrapContent ?? null;
    this.loadEditorSessionClassPort = options.loadEditorSessionClass;
    this.onSessionAssigned = options.onSessionAssigned ?? null;
    this.shouldUseDrawioPreview = options.shouldUseDrawioPreview ?? (() => true);
    this.session = null;
  }

  getSession() {
    return this.session;
  }

  loadEditorSessionClass() {
    return this.loadEditorSessionClassPort();
  }

  waitForNextPaint() {
    return new Promise((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(resolve);
      });
    });
  }

  cleanupSession() {
    this.session?.destroy();
    this.session = null;
    this.attachEditorScroller(null);
    this.cleanupAfterSessionDestroy();
  }

  prepareForFileOpen(filePath, { drawioMode = null, resetConnectionState = true } = {}) {
    this.onViewModeReset();
    this.onBeforeFileOpen();
    this.stateStore.connectionHelpShown = false;
    if (resetConnectionState) {
      this.stateStore.connectionState = { status: 'connecting', unreachable: false };
    }
    this.stateStore.currentDrawioMode = drawioMode ?? null;
    this.stateStore.currentFilePath = filePath;
    this.onUpdateCurrentFile(filePath);
    this.onUpdateLobbyCurrentFile(filePath);
    this.onUpdateActiveFile(filePath);
    this.onUpdateVisibleChrome(filePath, {
      displayName: this.getDisplayName(filePath),
      drawioMode,
      isMarkdown: isMarkdownFilePath(filePath),
    });
    this.showEditorLoading();
    this.renderPresence();

    return { supportsBacklinks: supportsBacklinksForFilePath(filePath) };
  }

  finalizeFileOpen({
    isBase = false,
    isCanvas = false,
    isDrawio = false,
    filePath,
    isExcalidraw = false,
    isHtml = false,
    isImage = false,
    isPdf = false,
    supportsBacklinks,
  }) {
    if (isCanvas) this.onRenderCanvasPreview(filePath);
    if (isExcalidraw) this.onRenderExcalidrawPreview(filePath);
    if (isBase || isBaseFilePath(filePath)) this.onRenderBasePreview(filePath);
    if (isDrawio) this.onRenderDrawioPreview(filePath);
    if (isHtml) this.onRenderHtmlPreview({ content: this.session?.getText?.() ?? '' });
    if (isImage) this.onRenderImagePreview(filePath);
    if (isPdf) this.onRenderPdfPreview(filePath);
    if (isStructurizrFilePath(filePath)) {
      this.onRenderStructurizrPreview(filePath, {
        source: this.session?.getText?.() ?? '',
      });
    }
    this.onSyncWrapToggle();
    if (supportsBacklinks) this.loadBacklinks(filePath);
  }

  async openFile(filePath, { drawioMode = null } = {}) {
    if (!this.isTabActive()) {
      return false;
    }

    if (!filePath || !this.getVaultFileList().includes(filePath)) {
      this.cleanupSession();
      this.stateStore.sessionLoadToken += 1;
      this.onFileOpenError({ code: 'not-found', filePath });
      return false;
    }

    const normalizedDrawioMode = drawioMode ?? null;
    const currentDrawioMode = this.stateStore.currentDrawioMode ?? null;
    const isDrawio = isDrawioFilePath(filePath) && drawioMode !== 'text' && this.shouldUseDrawioPreview(filePath);
    const isExcalidraw = isExcalidrawFilePath(filePath);
    const isCanvas = isCanvasFilePath(filePath);
    const isBase = isBaseFilePath(filePath);
    const isImage = isImageAttachmentFilePath(filePath);
    const isPdf = isPdfFilePath(filePath);
    const isHtml = isHtmlFilePath(filePath);
    const isMermaid = isMermaidFilePath(filePath);
    const isPlantUml = isPlantUmlFilePath(filePath);
    const isStructurizrWorkspace = isStructurizrFilePath(filePath);

    if (
      filePath === this.stateStore.currentFilePath
      && normalizedDrawioMode === currentDrawioMode
      && (this.session || isDrawio || isExcalidraw || isCanvas || isImage || isPdf)
    ) {
      this.onUpdateActiveFile(filePath);
      this.onUpdateLobbyCurrentFile(filePath);
      return true;
    }

    const loadToken = ++this.stateStore.sessionLoadToken;
    const openStartedAt = performance.now();

    // Reserve the old preview's height while it still has layout. Destroying
    // the editor first would move the entire note just to measure it again.
    this.session?.finishPreviewEdit?.(false);
    this.beginDocumentLoad();
    this.cleanupSession();
    const chromeState = this.prepareForFileOpen(filePath, {
      drawioMode: normalizedDrawioMode,
      resetConnectionState: !isDrawio && !isExcalidraw && !isImage && !isPdf,
    });

    if (isDrawio || isExcalidraw || isCanvas || isImage || isPdf) {
      this.onSessionAssigned?.(null);

      if (loadToken !== this.stateStore.sessionLoadToken) {
        return;
      }

      this.onFileOpenReady(null);
      this.finalizeFileOpen({
        filePath,
        isBase,
        isCanvas,
        isDrawio,
        isExcalidraw,
        isImage,
        isPdf,
        session: null,
        supportsBacklinks: chromeState.supportsBacklinks,
      });
      return true;
    }
    let fileOpenReady = false;
    let liveSyncComplete = false;
    // Local live sync usually supplies the note before the read-only fallback
    // could be displayed. Keep most of the 150 ms window for slower connections.
    const bootstrapPromise = (async () => {
      if (!this.loadBootstrapContent) return null;
      if (isMarkdownFilePath(filePath)) await delay(BOOTSTRAP_READ_DELAY_MS);
      if (liveSyncComplete || loadToken !== this.stateStore.sessionLoadToken) return null;
      return this.loadBootstrapContent(filePath);
    })().catch(() => null);

    const EditorSession = await this.loadEditorSessionClass();
    if (loadToken !== this.stateStore.sessionLoadToken) {
      return false;
    }
    const session = this.createEditorSession(EditorSession, {
      filePath,
      getFileList: this.getFileList,
      lineWrappingEnabled: this.getLineWrappingEnabled(),
      localUser: this.getLocalUser(),
      vimModeEnabled: this.getVimModeEnabled(),
      onAwarenessChange: () => this.onFileAwarenessChange(),
      onConnectionChange: (state) => this.onConnectionChange(state),
      onCommentsChange: (threads) => this.onCommentsChange?.(threads),
      onContentChange: () => {
        if (isExcalidraw) {
          return;
        }

        this.onContentChange({
          isBase,
          isHtml,
          isMermaid,
          isPlantUml,
          isStructurizrWorkspace,
        });
      },
      onImagePaste: (file) => this.onImagePaste?.(file),
      preferredUserName: this.getStoredUserName(),
      onSelectionChange: (anchor) => this.onSelectionChange?.(anchor),
      theme: this.getTheme(),
    });

    this.session = session;
    this.onSessionAssigned?.(session);

    try {
      let fileOpenFinalized = false;
      const attachEditor = () => {
        this.attachEditorScroller(this.scrollContainerForSession(session));
        session.applyTheme(this.getTheme());
      };
      const readySession = async () => {
        if (fileOpenReady || loadToken !== this.stateStore.sessionLoadToken) {
          return;
        }

        fileOpenReady = true;
        attachEditor();
        this.onFileOpenReady(session);
        session.requestMeasure();
        await this.waitForNextPaint();

        if (fileOpenFinalized || loadToken !== this.stateStore.sessionLoadToken) {
          return;
        }

        fileOpenFinalized = true;
        this.finalizeFileOpen({
          filePath,
          isBase,
          isExcalidraw,
          isHtml,
          session,
          supportsBacklinks: chromeState.supportsBacklinks,
        });
      };


      const initializePromise = session.initialize(filePath);
      const liveSyncPromise = (async () => {
        await initializePromise;

        if (loadToken !== this.stateStore.sessionLoadToken) {
          return false;
        }

        await session.waitForInitialSync(null);
        if (loadToken !== this.stateStore.sessionLoadToken) {
          return false;
        }

        liveSyncComplete = true;
        session.activateCollaborativeView?.();
        session.ensureInitialContent?.();
        if (!fileOpenReady) {
          await readySession();
        } else {
          attachEditor();
          session.requestMeasure();
        }
        if (loadToken !== this.stateStore.sessionLoadToken) {
          return false;
        }
        this.onEditorEditable?.(session);
        return true;
      })();

      const bootstrapVisibilityPromise = (async () => {
        const bootstrapContent = await Promise.race([
          bootstrapPromise,
          liveSyncPromise.then(() => null),
        ]);
        if (
          bootstrapContent === null
          || liveSyncComplete
          || fileOpenReady
          || loadToken !== this.stateStore.sessionLoadToken
        ) {
          return false;
        }

        const elapsedMs = performance.now() - openStartedAt;
        const remainingDelayMs = Math.max(0, BOOTSTRAP_RENDER_DELAY_MS - elapsedMs);
        if (remainingDelayMs > 0) {
          const winner = await Promise.race([
            liveSyncPromise.then((didSync) => (didSync ? 'live-sync' : 'stale')),
            delay(remainingDelayMs).then(() => 'timeout'),
          ]);
          if (winner === 'live-sync') {
            return false;
          }
        }

        if (
          liveSyncComplete
          || fileOpenReady
          || loadToken !== this.stateStore.sessionLoadToken
        ) {
          return false;
        }

        const didApplyBootstrap = session.showBootstrapContent({
          content: bootstrapContent,
          filePath,
        });
        if (!didApplyBootstrap && !session.hasBootstrapContent?.()) {
          return false;
        }

        await readySession();
        return true;
      })();

      await initializePromise;

      if (loadToken !== this.stateStore.sessionLoadToken) {
        return false;
      }

      await Promise.all([liveSyncPromise, bootstrapVisibilityPromise]);

      if (loadToken !== this.stateStore.sessionLoadToken) {
        return false;
      }

      if (!fileOpenReady) {
        session.ensureInitialContent?.();
        await readySession();
      }
      return true;
    } catch (error) {
      if (loadToken !== this.stateStore.sessionLoadToken) {
        return false;
      }
      console.error('[app] Failed to initialize editor:', error);
      session.destroy();
      this.attachEditorScroller(null);
      if (this.session === session) {
        this.session = null;
      }

      this.onFileOpenError({ code: 'load-failed', filePath });
      return false;
    }
  }
}

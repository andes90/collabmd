import { setDiagramActionButtonIcon } from '../presentation/diagram-action-button.js';
import { PdfPreviewController } from '../application/pdf-preview-controller.js';
import { isLargeMarkdownDocument } from '../application/preview-render-profile.js';
import { PreviewRenderer } from '../application/preview-renderer.js';
import { createPreviewEmbed, formatSelection } from '../application/app-shell/preview-editing.js';
import { renderWebMcpDiagram } from '../application/webmcp-diagram-renderer.js';
import { toggleQuickSwitcherInstance } from '../application/quick-switcher-loader.js';
import { WorkspaceRouteController } from '../application/workspace-route-controller.js';
import { WikiLinkFileController } from '../application/wiki-link-file-controller.js';
import { WorkspacePreviewController } from '../application/workspace-preview-controller.js';
import { StructurizrPreviewController } from '../application/structurizr-preview-controller.js';
import { WorkspaceCoordinator } from '../application/workspace-coordinator.js';
import { getVaultFileKind, isMarkdownFilePath } from '../../domain/file-kind.js';
import { exportDirectory, exportDocument, initializeExportBridge } from '../export/export-host.js';
import { chatFeature } from '../application/app-shell/chat-feature.js';
import { commentsFeature } from '../application/app-shell/comments-feature.js';
import { gitFeature } from '../application/app-shell/git-feature.js';
import { presenceFeature } from '../application/app-shell/presence-feature.js';
import { uiFeatureIdentityMethods } from '../application/app-shell/ui-feature-identity.js';
import { uiFeatureShellMethods } from '../application/app-shell/ui-feature-shell.js';
import { uiFeatureSidebarMethods } from '../application/app-shell/ui-feature-sidebar.js';
import { uiFeatureTabActivityMethods } from '../application/app-shell/ui-feature-tab-activity.js';
import { uiFeatureToolbarMethods } from '../application/app-shell/ui-feature-toolbar.js';
import { workspaceFeature } from '../application/app-shell/workspace-feature.js';
import { browserNotifications } from '../browser-utils.js';
import { LOBBY_CHAT_MESSAGE_MAX_LENGTH } from '../domain/lobby-chat.js';
import { apiRequest } from '../infrastructure/api-client-utils.js';
import { BrowserPreferencesPort } from '../infrastructure/browser-preferences-port.js';
import { hostedApiClient } from '../infrastructure/hosted-api-client.js';
import { AppVersionMonitor } from '../infrastructure/app-version-monitor.js';
import { gitApiClient } from '../infrastructure/git-api-client.js';
import {
  getActiveVaultId,
  getHashRoute,
  getRuntimeConfig,
  setActiveVaultId,
  navigateToFile,
  navigateToGitCommit,
  navigateToGitDiff,
  navigateToGitFileHistory,
  navigateToGitFilePreview,
  navigateToGitHistory,
} from '../infrastructure/runtime-config.js';
import { TabActivityLock } from '../infrastructure/tab-activity-lock.js';
import { vaultApiClient } from '../infrastructure/vault-api-client.js';
import { WebMcpToolRegistry } from '../infrastructure/webmcp-tool-registry.js';
import { bindAppShellElements } from './app-shell-elements.js';
import { createLazyLobbyPresence, createLazyWorkspaceSyncClient } from './lazy-collab-clients.js';
import { AgentConnectionController } from '../presentation/agent-connection-controller.js';
import { BacklinksPanel } from '../presentation/backlinks-panel.js';
import { HostedWorkspaceGateController } from '../presentation/hosted-workspace-gate-controller.js';
import { TeamSettingsController } from '../presentation/team-settings-controller.js';
import { SettingsController } from '../presentation/settings-controller.js';
import { CommentOverviewController } from '../presentation/comment-overview-controller.js';
import { CommentUiController } from '../presentation/comment-ui-controller.js';
import { FileExplorerController } from '../presentation/file-explorer-controller.js';
import { FileHistoryViewController } from '../presentation/file-history-view-controller.js';
import { BasesPreviewController } from '../presentation/bases-preview-controller.js';
import { DrawioEmbedController } from '../presentation/drawio-embed-controller.js';
import { CanvasEmbedController } from '../presentation/canvas-embed-controller.js';
import { ExcalidrawEmbedController } from '../presentation/excalidraw-embed-controller.js';
import { GitDiffViewController } from '../presentation/git-diff-view-controller.js';
import { GitPanelController } from '../presentation/git-panel-controller.js';
import { LayoutController } from '../presentation/layout-controller.js';
import { OutlineController } from '../presentation/outline-controller.js';
import { attachTableResizers } from '../presentation/preview-table-resizers.js';
import { ScrollSyncController } from '../presentation/scroll-sync-controller.js';
import { ThemeController } from '../presentation/theme-controller.js';
import { ToastController } from '../presentation/toast-controller.js';
import { VideoEmbedController } from '../presentation/video-embed-controller.js';
import { ImageLightboxController } from '../presentation/image-lightbox-controller.js';

const APP_SHELL_FEATURES = [
  chatFeature,
  commentsFeature,
  gitFeature,
  presenceFeature,
  {
    ...uiFeatureShellMethods,
    ...uiFeatureSidebarMethods,
    ...uiFeatureIdentityMethods,
    ...uiFeatureToolbarMethods,
    ...uiFeatureTabActivityMethods,
  },
  workspaceFeature,
];

export class CollabMdAppShell {
  get connectionHelpShown() { return this.workspaceState.connectionHelpShown; }
  set connectionHelpShown(value) { this.workspaceState.connectionHelpShown = value; }

  get connectionState() { return this.workspaceState.connectionState; }
  set connectionState(value) { this.workspaceState.connectionState = value; }

  get currentDrawioMode() { return this.workspaceState.currentDrawioMode; }
  set currentDrawioMode(value) { this.workspaceState.currentDrawioMode = value; }

  get sessionLoadToken() { return this.workspaceState.sessionLoadToken; }
  set sessionLoadToken(value) { this.workspaceState.sessionLoadToken = value; }

  constructor() {
    for (const feature of APP_SHELL_FEATURES) {
      for (const [name, method] of Object.entries(feature)) {
        if (!(name in this)) this[name] = method;
      }
    }
    this.elements = bindAppShellElements();
    this.workspaceState = {
      connectionHelpShown: false,
      connectionState: { status: 'disconnected', unreachable: false },
      currentDrawioMode: null,
      currentFilePath: null,
      sessionLoadToken: 0,
    };
    this.runtimeConfig = getRuntimeConfig();
    this.activeSidebarTab = 'files';
    this.chatInitialSyncComplete = false;
    this.chatIsOpen = false;
    this.chatMessageIds = new Set();
    this.chatMessages = [];
    this.chatUnreadCount = 0;
    this.fileExplorerReady = false;
    this.followedCursorSignature = '';
    this.followedUserClientId = null;
    this.gitRepoAvailable = false;
    this.globalUsers = [];
    this.isTabActive = false;
    this.presencePanelOpen = false;
    this.navigation = {
      getHashRoute,
      navigateToFile: (filePath, options = {}) => {
        const { preserveFollow = false, ...routeOptions } = options;
        if (!preserveFollow && filePath !== this.currentFilePath) {
          this.stopFollowingUser();
        }
        return navigateToFile(filePath, routeOptions);
      },
      navigateToGitCommit,
      navigateToGitDiff,
      navigateToGitFileHistory,
      navigateToGitFilePreview,
      navigateToGitHistory,
    };
    this.preferences = new BrowserPreferencesPort();
    // Start new visitors in Visual, preserving the previous Split default for returning users.
    if (!this.preferences.getViewMode() && !this.preferences.getUserName()) {
      this.preferences.setViewMode('preview');
    }
    this.notifications = browserNotifications;
    this.gitApiClient = gitApiClient;
    this.vaultApiClient = vaultApiClient;
    this._session = null;
    this._hasPromptedForDisplayName = false;
    this._basePreviewRenderTimer = null;
    this._backlinkRefreshTimer = null;
    this._previewLayoutResizeObserver = null;
    this._reloadPromptShown = false;
    this._staticPreviewDocument = null;
    this.pendingGitResetPath = null;
    this.chatTimeFormatter = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
    this.lobbyChatMessageMaxLength = LOBBY_CHAT_MESSAGE_MAX_LENGTH;
    this.quickSwitcher = null;
    this.quickSwitcherModulePromise = null;
    this.fileExplorerReadyPromise = Promise.resolve();
    this.mobileBreakpointQuery = window.matchMedia('(max-width: 768px)');
    this.sidebarDrawerQuery = window.matchMedia('(max-width: 1024px)');
    this.pendingWorkspaceRequestIds = new Set();
    this.versionMonitor = new AppVersionMonitor({
      currentBuildId: this.runtimeConfig.build?.id,
      onUpdateAvailable: (payload) => this.promptForVersionReload(payload),
      runtimeConfig: this.runtimeConfig,
    });

    this.lobby = createLazyLobbyPresence({
      preferredUserName: this.getStoredUserName(),
      onChange: (users) => this.updateGlobalUsers(users),
      onChatChange: (messages, meta) => this.updateChatMessages(messages, meta),
    });
    this.workspaceSync = createLazyWorkspaceSyncClient({
      onTreeChange: (tree, metadata = {}) => {
        this.fileExplorer.setTree(tree, metadata);
        this.handleCommentOverviewWorkspaceTreeChange?.();
        this.fileExplorerReady = true;
      },
      onWorkspaceEvent: (event) => {
        void this.handleIncomingWorkspaceEvent(event);
      },
    });

    this.toastController = new ToastController(this.elements.toastContainer);
    this.chatToastController = new ToastController(this.elements.chatToastContainer);
    this.agentConnectionController = new AgentConnectionController({
      apiClient: {
        createConnection: (payload) => apiRequest('/agent/connections', { body: payload, fallback: 'Failed to create Agent Connection', method: 'POST' }),
        listConnections: () => apiRequest('/agent/connections', { fallback: 'Failed to load Agent Connections' }),
        revokeConnection: (id) => apiRequest(`/agent/connections/${encodeURIComponent(id)}`, { fallback: 'Failed to revoke Agent Connection', method: 'DELETE' }),
      },
      closeToolbarMenu: () => this.closeToolbarOverflowMenu(),
      content: this.elements.agentConnectionContent,
      dialog: this.elements.agentConnectionDialog,
      runtimeConfig: this.runtimeConfig,
      toastController: this.toastController,
      trigger: this.elements.connectAgentButton,
    });
    this.teamSettingsController = new TeamSettingsController({
      apiClient: hostedApiClient,
      closeToolbarMenu: () => this.closeToolbarOverflowMenu(),
      content: this.elements.teamSettingsContent,
      dialog: this.elements.teamSettingsDialog,
      toastController: this.toastController,
      trigger: this.elements.teamSettingsButton,
    });
    this.settingsController = new SettingsController({
      closeToolbarMenu: () => this.closeToolbarOverflowMenu(),
      commentHighlightSelect: this.elements.settingsCommentHighlight,
      dialog: this.elements.userSettingsDialog,
      preferences: this.preferences,
      tableWrapCheckbox: this.elements.settingsTableWrap,
      onChange: () => this.commentUi?.refreshLayout?.(),
      trigger: this.elements.userSettingsButton,
    });
    this.hostedGateController = new HostedWorkspaceGateController({
      apiClient: hostedApiClient,
      appRoot: this.elements.appShell,
      gate: this.elements.hostedGate,
      runtimeConfig: this.runtimeConfig,
      teamSettingsController: this.teamSettingsController,
    });
    const callAgentTool = (...args) => this.vaultApiClient.callAgentTool(...args);
    this.webMcpTools = new WebMcpToolRegistry({
      acknowledgeToolCall: ({ input, name, preparation, result, signal }) => {
        if (
          name !== 'edit_excalidraw'
          || input.path !== this.currentFilePath
        ) {
          return null;
        }
        return this.excalidrawEmbed?.waitForAgentPaint(input.path, result.revision, {
          afterRevision: preparation?.revision,
          signal,
        });
      },
      callTool: (name, input, options) => name === 'render_diagram'
        ? renderWebMcpDiagram(input, {
            callTool: callAgentTool,
            getMermaid: () => this.previewRenderer.mermaidHydrator.ensureMermaid(),
            signal: options?.signal,
          })
        : callAgentTool(name, input, options),
      getActiveContext: async () => {
        const activePath = this.currentFilePath;
        const session = this.session;
        const context = session?.activeFilePath === activePath
          ? await session.getAgentContext()
          : null;
        if (activePath !== this.currentFilePath || session !== this.session) {
          throw new Error('Active document changed; request active context again');
        }
        return {
          ...context,
          activeDiagramPath: this.isExcalidrawFile(activePath) ? activePath : null,
          activePath,
        };
      },
      getIsTabActive: () => this.isTabActive && (
        !this.runtimeConfig.vaults.length || getActiveVaultId(this.runtimeConfig) === this.runtimeConfig.vaults[0].id
      ),
      onDidMutate: () => {
        this.toastController.show('Agent-assisted Vault change applied. Review it before committing.');
      },
      prepareToolCall: async ({ input, name, signal }) => {
        if (
          ![
            'edit_excalidraw',
            'inspect_excalidraw',
            'read_document',
            'verify_excalidraw',
          ].includes(name)
          || input.path !== this.currentFilePath
        ) {
          return null;
        }
        const preparation = await this.excalidrawEmbed?.flushPendingAgentWrites(input.path, { signal });
        if (['timeout', 'unavailable'].includes(preparation?.status)) {
          throw new Error('The active Excalidraw editor did not confirm its latest collaboration update');
        }
        return preparation;
      },
    });
    this.fileExplorer = new FileExplorerController({
      mobileBreakpointQuery: this.sidebarDrawerQuery,
      onDirectoryExport: (directoryPath, format) => this.handleDirectoryExportRequest(directoryPath, format),
      onFileDelete: () => this.navigation.navigateToFile(null),
      onFileSelect: (filePath, options) => this.workspaceRouteController.handleFileSelection(filePath, {
        ...options,
        closeSidebarOnMobile: true,
      }),
      onShowFileExtensionsChange: (showFileExtensions) => {
        this.preferences.setFileTreeShowExtensions(showFileExtensions);
      },
      pendingWorkspaceRequestIds: this.pendingWorkspaceRequestIds,
      showFileExtensions: this.preferences.getFileTreeShowExtensions(),
      toastController: this.toastController,
      vaultClient: this.vaultApiClient,
      // ponytail: reload keeps the file hash, so the same path reopens in the new vault
      vaultSwitcher: {
        activeVaultId: getActiveVaultId(this.runtimeConfig),
        vaults: this.runtimeConfig.vaults ?? [],
        onVaultSelect: async (vaultId) => {
          if (!vaultId || vaultId === getActiveVaultId(this.runtimeConfig)) {
            return;
          }
          if (!await this.workspaceRouteController.prepareActiveEmbedDisconnect()) return;
          setActiveVaultId(vaultId);
          const url = new URL(window.location.href);
          url.searchParams.set('vault', vaultId);
          window.location.assign(url.toString());
        },
      },
    });
    this.commentsOverview = new CommentOverviewController({
      onOverviewChange: (_overview, { threadCounts }) => {
        this.fileExplorer.setThreadCounts(threadCounts);
      },
      onThreadSelect: (payload) => this.openCommentOverviewThread(payload),
      panelElement: this.elements.commentOverviewPanel,
      toastController: this.toastController,
      vaultApiClient: this.vaultApiClient,
    });
    this.gitPanel = new GitPanelController({
      enabled: this.runtimeConfig.gitEnabled !== false,
      gitApiClient: this.gitApiClient,
      onCommitStaged: () => this.openGitCommitDialog(),
      onOpenPullBackup: (backupId) => backupId && window.open(gitApiClient.getPullBackupSummaryUrl(backupId), '_blank', 'noopener,noreferrer'),
      onPullBranch: () => this.pullGitBranch(),
      onPushBranch: () => this.pushGitBranch(),
      onRepoChange: (isGitRepo, status) => this.handleGitRepoChange(isGitRepo, status),
      onResetFile: (filePath, { scope }) => this.openGitResetDialog(filePath, { scope }),
      onSelectCommit: (hash, { path }) => this.handleGitCommitSelection(hash, { closeSidebarOnMobile: true, path }),
      onSelectDiff: (filePath, { scope }) => this.handleGitDiffSelection(filePath, { closeSidebarOnMobile: true, scope }),
      onStageAll: () => this.stageAllGitFiles(),
      onStageFile: (filePath, { scope }) => this.stageGitFile(filePath, { scope }),
      onUnstageAll: () => this.unstageAllGitFiles(),
      onUnstageFile: (filePath, { scope }) => this.unstageGitFile(filePath, { scope }),
      onViewAllDiff: () => this.handleGitDiffSelection(null, { closeSidebarOnMobile: true, scope: 'all' }),
      searchInput: this.elements.gitSearchInput,
      toastController: this.toastController,
    });
    this.outlineController = new OutlineController({
      mobileBreakpointQuery: this.mobileBreakpointQuery,
      getEditorLine: (ratio) => !this.mobileBreakpointQuery.matches || this.layoutController.currentView === 'preview'
        ? null
        : this.session?.getTopVisibleLineNumber(ratio),
      onNavigateToHeading: ({ headingId, sourceLine }) => {
        const heading = document.getElementById(headingId);
        if (this.elements.previewContent?.contains(heading)) {
          this.unfoldPreviewHeading(heading);
        }
        if (!Number.isFinite(sourceLine)) return;
        this.scrollSyncController.notePreviewNavigation(250, headingId);
        if (this.layoutController.currentView !== 'preview') this.session?.scrollToLine(sourceLine, 0);
      },
      onWillOpen: () => {
        this.commentUi?.closeDrawer();
        if (this.mobileBreakpointQuery.matches && this.previewRenderer.previewRenderStale) {
          this.previewRenderer.queueRender();
        }
      },
    });
    this.videoEmbed = new VideoEmbedController({
      previewElement: this.elements.previewContent,
    });
    this.basesPreview = new BasesPreviewController({
      getActiveFilePath: () => this.currentFilePath,
      getSession: () => this.session,
      onOpenFile: (filePath) => filePath && this.navigation.navigateToFile(filePath),
      previewElement: this.elements.previewContent,
      replaceBaseSource: ({ path, source }) => {
        if (path && path === this.currentFilePath) {
          this.session?.replaceText?.(source);
        }
      },
      toastController: this.toastController,
      vaultApiClient: this.vaultApiClient,
    });
    this.imageLightbox = new ImageLightboxController({
      previewElement: this.elements.previewContent,
    });
    const onPreviewLayoutChange = () => {
      this.session?.refreshPreviewCursors?.();
      this.scrollSyncController.invalidatePreviewBlocks();
      this.applyPendingPreviewRouteAnchor({ behavior: 'auto', clearMissing: false });
      this.schedulePreviewLayoutSync({ delayMs: 0 });
      this.refreshCommentUiLayout();
    };
    let detachTableResizers;
    let staticHighlighting;
    const hasVisualEditor = () => Boolean(this.session?.mountPreview && !this._staticPreviewDocument && isMarkdownFilePath(this.currentFilePath));
    this.previewRenderer = new PreviewRenderer({
      setActionIcon: setDiagramActionButtonIcon,
      getContent: () => this.getPreviewSource(),
      getFileList: () => this.fileExplorer.flatDocumentFiles,
      getPreviewVisible: () => (
        Boolean(this._staticPreviewDocument)
        || this.layoutController?.currentView !== 'editor'
        || (this.mobileBreakpointQuery.matches && this.outlineController.outlineOpen)
      ),
      getTheme: () => this.themeController?.getTheme?.() ?? 'dark',
      getWikiLinkAutoCreate: () => this.runtimeConfig.wikiLinkAutoCreate !== false,
      loadFileSource: async (filePath) => {
        const payload = await this.vaultApiClient.readFile(filePath);
        return String(payload?.content ?? '');
      },
      getSourceFilePath: () => this.currentFilePath,
      onAfterRenderCommit: (_previewElement, stats) => {
        if (hasVisualEditor()) {
          this.session?.mountPreview?.(this.previewRenderer.renderHost, (match) => createPreviewEmbed(this, match));
        } else if (this.previewRenderer.renderHost?.querySelector('pre > code[class^="language-"]')) {
          const host = this.previewRenderer.renderHost;
          import('../infrastructure/preview-code-highlighting.js').then(({ PreviewCodeHighlighting }) => {
            if (stats.renderVersion !== this.previewRenderer.activeRenderVersion || !host.isConnected) return;
            staticHighlighting ??= new PreviewCodeHighlighting();
            staticHighlighting.refresh(host, this.themeController.getTheme());
          }).catch(() => {
            // The escaped fence remains readable if the optional chunk is unavailable.
          });
        }
        this.session?.refreshPreviewCursors?.();
        this.videoEmbed.reconcileEmbeds(this.elements.previewContent);
        this.basesPreview.reconcileEmbeds(this.elements.previewContent);
        this.drawioEmbed.reconcileEmbeds(this.elements.previewContent);
        this.excalidrawEmbed.reconcileEmbeds(this.elements.previewContent, { isLargeDocument: stats.isLargeDocument });
        this.scrollSyncController.setLargeDocumentMode(stats.isLargeDocument);
        this.syncPreviewControls();
        detachTableResizers = attachTableResizers(this.elements.previewContent, {
          documentKey: [getActiveVaultId(this.runtimeConfig), this.currentFilePath],
          preferences: this.preferences,
          onChange: onPreviewLayoutChange,
        });
        this.applyPendingPreviewRouteAnchor({ behavior: 'auto', clearMissing: true });

        this.schedulePreviewLayoutSync({ delayMs: 0 });
        this.refreshCommentUiLayout();
      },
      onBeforeRenderCommit: () => {
        staticHighlighting?.destroy();
        this.session?.finishPreviewEdit?.();
        detachTableResizers?.();
        detachTableResizers = null;
        this.videoEmbed.detachForCommit();
        this.drawioEmbed.detachForCommit();
        this.excalidrawEmbed.detachForCommit();
      },
      onPreviewLayoutChange,
      outlineController: this.outlineController,
      plantUmlRenderClient: this.vaultApiClient,
      previewContainer: this.elements.previewContainer,
      previewElement: this.elements.previewContent,
      toastController: this.toastController,
    });
    this.themeController = new ThemeController({ onChange: (theme) => this.handleThemeChange(theme) });
    let readingLine = null;
    this.layoutController = new LayoutController({
      panelPreferences: this.preferences,
      preferredView: this.preferences.getViewMode() || 'split',
      mobileBreakpointQuery: this.mobileBreakpointQuery,
      onMeasureEditor: () => this.session?.requestMeasure(),
      onPreferredViewChange: (view) => this.preferences.setViewMode(view),
      onViewChange: (view) => {
        this.session?.finishPreviewEdit?.();
        if (Number.isFinite(readingLine)) {
          this.session?.scrollToLine(readingLine, 0);
          readingLine = null;
        }
        if (!this.currentFilePath && !this._staticPreviewDocument) {
          return;
        }
        // Reflow an up-to-date preview in place. Replacing it on a Split /
        // Visual switch can discard the first click in the new layout.
        if (view !== 'editor' && !this.previewRenderer.previewRenderStale
          && ['markdown', 'mermaid', 'plantuml'].includes(getVaultFileKind(this.currentFilePath))
          && this.previewRenderer.renderedMarkdown === this.getPreviewSource()) {
          onPreviewLayoutChange();
          return;
        }
        this.previewRenderer.queueRender();
      },
      onViewRequest: (view) => {
        if (this.handleLayoutViewRequest(view) === false) return false;
        if (this.layoutController.currentView === 'preview' && view !== 'preview' && isMarkdownFilePath(this.currentFilePath)) {
          readingLine = this.scrollSyncController.getReadingLine();
        }
        return true;
      },
    });
    this.scrollSyncController = new ScrollSyncController({
      getEditorLineNumber: () => this.session?.getTopVisibleLineNumber(0.35) ?? 1,
      onEditorScrollActivityChange: (isActive) => this.workspacePreviewController.handleEditorScrollActivityChange(isActive),
      previewContainer: this.elements.previewContainer,
      previewElement: this.elements.previewContent,
      scrollEditorToLine: (lineNumber, viewportRatio) => this.session?.scrollToLine(lineNumber, viewportRatio),
    });
    this.pdfPreview = new PdfPreviewController({
      getTheme: () => this.themeController.getTheme(),
    });
    this.backlinksPanel = new BacklinksPanel({
      headerPanelElement: this.elements.backlinksHeaderPanel,
      inlinePanelElement: this.elements.backlinksInlinePanel,
      loadBacklinks: (filePath, options = {}) => this.vaultApiClient.readBacklinks(filePath, options),
      onBeforeToggle: () => this.scrollSyncController.suspendSync(250),
      onFileSelect: (filePath) => this.workspaceRouteController.handleFileSelection(filePath, {
        closeSidebarOnMobile: true,
      }),
      panelElement: this.elements.backlinksPanel,
    });
    this.canvasEmbed = new CanvasEmbedController({
      getLocalUser: () => this.lobby.getLocalUser(),
      getTheme: () => this.themeController.getTheme(),
      onAwarenessChange: () => this.updateFileAwareness(),
      onConnectionChange: (state) => this.handleConnectionChange(state),
      onOpenFile: (filePath, options) => {
        if (this.fileExplorer.flatFiles.includes(filePath)) this.navigation.navigateToFile(filePath, options);
      },
      toastController: this.toastController,
    });
    this.excalidrawEmbed = new ExcalidrawEmbedController({
      getLocalUser: () => this.lobby.getLocalUser(),
      getTheme: () => this.themeController.getTheme(),
      onOpenElement: ({ elementId, elementType, filePath } = {}) => {
        if (filePath && elementId) {
          this.navigation.navigateToFile(filePath, { elementId, elementType });
        }
      },
      onOpenFile: (filePath) => filePath && this.navigation.navigateToFile(filePath),
      onStopFollowing: () => this.stopFollowingUser(),
      onToggleQuickSwitcher: () => {
        void this.toggleQuickSwitcher();
      },
      previewContainer: this.elements.previewContainer,
      previewElement: this.elements.previewContent,
      toastController: this.toastController,
    });
    this.drawioEmbed = new DrawioEmbedController({
      getLocalUser: () => this.lobby.getLocalUser(),
      getTheme: () => this.themeController.getTheme(),
      onOpenFile: (filePath) => filePath && this.navigation.navigateToFile(filePath),
      onOpenTextFile: (filePath) => filePath && this.navigation.navigateToFile(filePath, { drawioMode: 'text' }),
      onToggleQuickSwitcher: () => {
        void this.toggleQuickSwitcher();
      },
      previewContainer: this.elements.previewContainer,
      previewElement: this.elements.previewContent,
      toastController: this.toastController,
      vaultApiClient: this.vaultApiClient,
    });
    this.commentUi = new CommentUiController({
      commentSelectionButton: this.elements.commentSelectionButton,
      onFormatSelection: (origin, action) => formatSelection(this, origin, action),
      commentsDrawer: this.elements.commentsDrawer,
      commentsDrawerEmpty: this.elements.commentsDrawerEmpty,
      commentsDrawerList: this.elements.commentsDrawerList,
      commentsToggleButton: this.elements.commentsToggleButton,
      editorContainer: this.elements.editorContainer,
      onWillOpenDrawer: () => {
        this._deferredCollabStylesPromise ??= import('../styles/deferred-collab.css');
        this.outlineController.close();
      },
      previewContainer: this.elements.previewContainer,
      previewElement: this.elements.previewContent,
      onCreateThread: ({ anchor, body }) => this.createCommentThread({ anchor, body }),
      onNavigateToLine: (lineNumber) => {
        const session = this.session;
        this.scrollSyncController.suspendSync(250);
        const didScroll = session?.scrollToLine(lineNumber, 0.2);
        if (didScroll) {
          requestAnimationFrame(() => {
            if (this.session !== session) {
              return;
            }

            this.scrollSyncController.suspendSync(0);
            this.scrollSyncController.syncPreviewToEditor();
          });
        }
      },
      onReplyToThread: (threadId, body) => this.replyToCommentThread(threadId, body),
      onToggleReaction: (threadId, messageId, emoji) => this.session?.toggleCommentReaction(threadId, messageId, emoji),
      onResolveThread: (threadId) => this.resolveCommentThread(threadId),
    });
    this.structurizrPreview = new StructurizrPreviewController({
      setActionIcon: setDiagramActionButtonIcon,
      enabled: this.runtimeConfig.structurizrEnabled === true,
      syncWorkspace: (payload) => this.vaultApiClient.syncStructurizrWorkspace(payload),
    });
    this.workspacePreviewController = new WorkspacePreviewController({
      setActionIcon: setDiagramActionButtonIcon,
      backlinksPanel: this.backlinksPanel,
      basesPreview: this.basesPreview,
      canvasEmbed: this.canvasEmbed,
      drawioEmbed: this.drawioEmbed,
      elements: this.elements,
      excalidrawEmbed: this.excalidrawEmbed,
      getDisplayName: (filePath) => this.getDisplayName(filePath),
      getSession: () => this.session,
      layoutController: this.layoutController,
      structurizrPreview: this.structurizrPreview,
      outlineController: this.outlineController,
      pdfPreview: this.pdfPreview,
      previewRenderer: this.previewRenderer,
      scrollSyncController: this.scrollSyncController,
      videoEmbed: this.videoEmbed,
    });
    this.wikiLinkFileController = new WikiLinkFileController({
      getCurrentFilePath: () => this.currentFilePath,
      getFileList: () => this.fileExplorer.flatDocumentFiles,
      navigation: this.navigation,
      refreshExplorer: () => this.fileExplorer.refresh(),
      toastController: this.toastController,
      vaultApiClient: this.vaultApiClient,
      wikiLinkAutoCreate: this.runtimeConfig.wikiLinkAutoCreate !== false,
    });
    this.gitDiffView = new GitDiffViewController({
      getTheme: () => this.themeController.getTheme(),
      gitApiClient: this.gitApiClient,
      onBackToHistory: ({ historyFilePath } = {}) => {
        if (historyFilePath) {
          this.navigation.navigateToGitFileHistory({ filePath: historyFilePath });
          return;
        }
        this.navigation.navigateToGitHistory();
      },
      onCommitStaged: () => this.openGitCommitDialog(),
      onOpenFile: (filePath) => filePath && this.navigation.navigateToFile(filePath),
      onStageFile: (filePath, { scope }) => this.stageGitFile(filePath, { scope }),
      onUnstageFile: (filePath, { scope }) => this.unstageGitFile(filePath, { scope }),
      preferences: this.preferences,
      toastController: this.toastController,
      vaultApiClient: this.vaultApiClient,
    });
    this.fileHistoryView = new FileHistoryViewController({
      diffRenderer: this.gitDiffView,
      gitApiClient: this.gitApiClient,
      onOpenCommitDiff: (hash, { historyFilePath, path }) => this.handleGitCommitSelection(hash, {
        closeSidebarOnMobile: false,
        historyFilePath,
        path,
      }),
      onOpenFile: (filePath) => filePath && this.navigation.navigateToFile(filePath),
      onOpenPreview: ({ hash, path, currentFilePath }) => this.handleGitFilePreviewSelection({
        hash,
        path,
        currentFilePath,
      }),
      onOpenWorkspaceDiff: (filePath) => this.handleGitDiffSelection(filePath, {
        closeSidebarOnMobile: false,
        scope: 'all',
      }),
      toastController: this.toastController,
    });
    this.tabActivityLock = new TabActivityLock({
      onActivated: ({ takeover }) => this.handleTabActivated({ takeover }),
      onBlocked: () => this.handleTabBlocked({ reason: 'active-elsewhere' }),
      onStolen: () => this.handleTabBlocked({ reason: 'taken-over' }),
    });
    let focusAtOpen;
    this.workspaceCoordinator = new WorkspaceCoordinator({
      attachEditorScroller: (scroller) => this.scrollSyncController.attachEditorScroller(scroller),
      beginDocumentLoad: () => this.previewRenderer.beginDocumentLoad(),
      cleanupAfterSessionDestroy: () => {
        this.canvasEmbed.unmount();
        this.scrollSyncController.setLargeDocumentMode(false);
        this.scrollSyncController.invalidatePreviewBlocks();
        this.outlineController.cleanup({ resetSections: true });
        this.followedCursorSignature = '';
        clearTimeout(this._backlinkRefreshTimer);
      },
      createEditorSession: (EditorSession, options) => new EditorSession({
        previewContent: this.elements.previewContent,
        editorContainer: this.elements.editorContainer,
        getFileList: (embed) => embed ? this.fileExplorer.flatFiles : options.getFileList(),
        initialTheme: options.theme,
        lineInfoElement: this.elements.lineInfo,
        lineWrappingEnabled: options.lineWrappingEnabled,
        localUser: options.localUser,
        vimModeEnabled: options.vimModeEnabled,
        onImagePaste: options.onImagePaste,
        onAwarenessChange: options.onAwarenessChange,
        onCommentsChange: options.onCommentsChange,
        onConnectionChange: options.onConnectionChange,
        onContentChange: options.onContentChange,
        onSelectionChange: options.onSelectionChange,
        preferredUserName: options.preferredUserName,
      }),
      getDisplayName: (filePath) => this.getDisplayName(filePath),
      getFileList: () => this.fileExplorer.flatDocumentFiles,
      getVaultFileList: () => this.fileExplorer.flatFiles,
      getLineWrappingEnabled: () => this.getStoredLineWrapping(),
      getVimModeEnabled: () => this.getStoredVimMode(),
      getLocalUser: () => this.lobby.getLocalUser(),
      getStoredUserName: () => this.getStoredUserName(),
      getTheme: () => this.themeController.getTheme(),
      isTabActive: () => this.isTabActive,
      loadBootstrapContent: async (filePath) => {
        const response = await this.vaultApiClient.readFile(filePath);
        return typeof response?.content === 'string' ? response.content : null;
      },
      loadEditorSessionClass: () => this.loadEditorSessionClass(),
      loadBacklinks: (filePath) => this.backlinksPanel.load(filePath),
      onBeforeFileOpen: () => {
        focusAtOpen = document.activeElement;
        clearTimeout(this._basePreviewRenderTimer);
        this._basePreviewRenderTimer = null;
        this.connectWorkspaceSync?.();
        this.session = null;
        this.commentUi.attachSession(null);
        this.layoutController.reset();
        this.workspacePreviewController.resetPreviewMode();
        this.workspaceRouteController.setActivePage('editor');
        this.clearInitialFileBootstrap();
      },
      onConnectionChange: (state) => this.handleConnectionChange(state),
      onContentChange: ({ isBase, isHtml, isStructurizrWorkspace }) => {
        void this.webMcpTools.refresh();
        this.handleCommentEditorContentChange();
        if (isHtml) {
          this.workspacePreviewController.renderHtmlFilePreview({
            content: this.session?.getText?.() ?? '',
          });
          return;
        }

        if (isBase) {
          this.scheduleBaseFilePreview(this.currentFilePath, {
            source: this.session?.getText?.() ?? '',
          });
          return;
        }

        if (isStructurizrWorkspace) {
          this.structurizrPreview.queueSync({
            filePath: this.currentFilePath,
            source: this.session?.getText?.() ?? '',
          });
          return;
        }

        if (
          !this.preferences.getViewMode()
          && this.layoutController.currentView === 'split'
          && isLargeMarkdownDocument(this.session?.getText?.() ?? '')
        ) {
          this.layoutController.setView('editor', { persist: false });
        }

        if (!this.session?.isEditingPreview?.()) this.previewRenderer.queueRender();
      },
      onCommentsChange: (threads) => this.handleCommentThreadsChange(threads),
      onFileAwarenessChange: () => this.updateFileAwareness(),
      onEditorEditable: () => {
        this.focusEditorAfterOpen(focusAtOpen);
        focusAtOpen = null;
      },
      onFileOpenError: (error) => this.workspaceRouteController.showFileOpenError(error),
      onFileOpenReady: () => {
        this.hideEditorLoading();
        if (this.currentFilePath) {
          this.preferences.recordRecentFile(this.currentFilePath);
        }
      },
      onSelectionChange: (anchor) => this.handleCommentSelectionChange(anchor),
      onImagePaste: (file) => this.handleEditorImageInsert(file),
      onSessionAssigned: (session) => {
        this.session = session;
        this.commentUi.attachSession(session);
      },
      onRenderDrawioPreview: (filePath) => this.workspacePreviewController.renderDrawioFilePreview(filePath),
      onRenderBasePreview: (filePath) => this.renderBaseFilePreview(filePath),
      onRenderCanvasPreview: (filePath) => this.workspacePreviewController.renderCanvasFilePreview(filePath),
      onRenderExcalidrawPreview: (filePath) => this.workspacePreviewController.renderExcalidrawFilePreview(filePath),
      onRenderHtmlPreview: (options) => this.workspacePreviewController.renderHtmlFilePreview(options),
      onRenderImagePreview: (filePath) => this.workspacePreviewController.renderImageFilePreview(filePath),
      onRenderPdfPreview: (filePath) => this.workspacePreviewController.renderPdfFilePreview(filePath),
      onRenderStructurizrPreview: (filePath, options) => this.workspacePreviewController.renderStructurizrFilePreview(filePath, options),
      onSyncWrapToggle: () => this.syncWrapToggle(),
      onUpdateActiveFile: (filePath) => this.fileExplorer.setActiveFile(filePath),
      onUpdateCurrentFile: (filePath) => {
        this.currentFilePath = filePath;
      },
      onUpdateLobbyCurrentFile: (filePath) => this.lobby.setCurrentFile(filePath),
      onUpdateVisibleChrome: (filePath, { displayName }) => {
        this.workspacePreviewController.syncFileChrome(filePath, {
          drawioMode: this.currentDrawioMode,
          preferPreviewForBase: this.isBaseFile(filePath),
        });
        this.syncCommentChrome(filePath);
        this.syncFileHistoryButton({ filePath, mode: 'editor' });
        this.syncReviewFileChangesButton({ filePath, mode: 'editor' });
        if (this.elements.activeFileName) {
          this.elements.activeFileName.textContent = displayName;
        }
      },
      onViewModeReset: () => this.workspacePreviewController.resetPreviewMode(),
      renderPresence: () => this.renderPresence(),
      scrollContainerForSession: (session) => session.getScrollContainer(),
      shouldUseDrawioPreview: () => Boolean(this.runtimeConfig.drawioBaseUrl),
      showEditorLoading: () => this.showEditorLoading(),
      stateStore: this.workspaceState,
    });
    this.workspaceRouteController = new WorkspaceRouteController({
      backlinksPanel: this.backlinksPanel,
      canvasEmbed: this.canvasEmbed,
      clearInitialFileBootstrap: () => this.clearInitialFileBootstrap(),
      clearStaticPreviewDocument: () => this.clearStaticPreviewDocument(),
      closeSidebarOnMobile: () => this.closeSidebarOnMobile(),
      drawioEmbed: this.drawioEmbed,
      elements: this.elements,
      excalidrawEmbed: this.excalidrawEmbed,
      fileHistoryView: this.fileHistoryView,
      fileExplorer: this.fileExplorer,
      getCurrentFilePath: () => this.currentFilePath,
      getIsTabActive: () => this.isTabActive,
      getSessionLoadToken: () => this.sessionLoadToken,
      gitDiffView: this.gitDiffView,
      gitPanel: this.gitPanel,
      imageLightbox: this.imageLightbox,
      layoutController: this.layoutController,
      lobby: this.lobby,
      navigation: this.navigation,
      onRouteChange: (filePath) => this.handleCommentOverviewRouteChange(filePath),
      onPendingTextWrites: () => this.toastController.show('Waiting for the server to receive your edits before leaving'),
      onFileRouteOpened: () => this.focusPendingCommentOverviewThread(),
      previewRenderer: this.previewRenderer,
      requestPreviewRouteAnchor: (anchorId, filePath) => this.requestPreviewRouteAnchor(anchorId, filePath),
      renderAvatars: () => this.renderAvatars(),
      renderPresence: () => this.renderPresence(),
      resetPreviewMode: () => this.workspacePreviewController.resetPreviewMode(),
      scrollSyncController: this.scrollSyncController,
      setCurrentFilePath: (value) => {
        this.currentFilePath = value;
        if (!value) {
          this.commentUi.setCurrentFile(null, { supported: false });
          this.handleCommentThreadsChange([]);
          this.handleCommentSelectionChange(null);
        }
      },
      setSession: (value) => {
        this.session = value;
        this.commentUi.attachSession(value);
      },
      setSessionLoadToken: (value) => {
        this.sessionLoadToken = value;
      },
      setSidebarTab: (value) => this.setSidebarTab(value),
      setSidebarVisibility: (showSidebar) => this.setSidebarVisibility(showSidebar),
      showGitCommit: (route) => this.showGitCommit(route),
      showGitDiff: (route) => this.showGitDiff(route),
      showGitFileHistory: (route) => this.showGitFileHistory(route),
      showGitFilePreview: (route) => this.showGitFilePreview(route),
      showGitHistory: () => this.showGitHistory(),
      syncMainChrome: (payload) => this.syncMainChrome(payload),
      videoEmbed: this.videoEmbed,
      workspaceCoordinator: this.workspaceCoordinator,
    });

  }

  get currentFilePath() { return this.workspaceState.currentFilePath; }
  set currentFilePath(value) {
    this.workspaceState.currentFilePath = value;
    const { activeFileFolder, activeFileName } = this.elements;
    if (activeFileFolder) activeFileFolder.textContent = value?.split('/').slice(0, -1).join(' / ') ?? '';
    if (activeFileName) activeFileName.title = value ?? '';
    document.title = value
      ? `${this.getDisplayName(value)} — CollabMD`
      : 'CollabMD — Collaborative Markdown Vault';
  }

  get session() { return this._session; }
  set session(value) {
    this._session = value;
    void this.webMcpTools?.refresh();
  }

  loadEditorSessionClass() {
    if (!this._editorSessionModulePromise) {
      this._editorSessionModulePromise = import('../infrastructure/editor-session.js')
        .then((module) => module.EditorSession);
    }

    return this._editorSessionModulePromise;
  }


  loadQuickSwitcherController() {
    return Promise.all([
      import('../presentation/quick-switcher-controller.js'),
      import('../styles/features/quick-switcher.css'),
    ]).then(([module]) => module.QuickSwitcherController);
  }

  async toggleQuickSwitcher() {
    return toggleQuickSwitcherInstance(this);
  }

  initializeExportBridge() {
    if (this._exportBridgeInitialized) return;
    initializeExportBridge({ onError: (message) => this.toastController?.show(message) });
    this._exportBridgeInitialized = true;
  }

  async handleDirectoryExportRequest(directoryPath, format) {
    try {
      const session = this.session;
      const hasCurrentBuffer = session?.activeFilePath === this.currentFilePath && session?.isInitialSyncComplete();
      await exportDirectory({
        currentFilePath: hasCurrentBuffer ? this.currentFilePath : '',
        currentMarkdownText: hasCurrentBuffer ? session.getText() : '',
        directoryPath,
        fileList: this.fileExplorer?.flatDocumentFiles ?? [],
        format,
      });
      return true;
    } catch (error) {
      this.toastController?.show(error instanceof Error ? error.message : 'Failed to start folder export');
      return false;
    }
  }

  async handleExportRequest(format) {
    const filePath = String(this.currentFilePath ?? '').trim();
    if (!isMarkdownFilePath(filePath)) {
      this.toastController?.show('Export is available for markdown notes only');
      return false;
    }
    try {
      await exportDocument({
        fileList: this.fileExplorer?.flatDocumentFiles ?? [],
        filePath,
        format,
        markdownText: this.session?.getText?.() ?? '',
        title: this.getDisplayName(filePath),
      });
      return true;
    } catch (error) {
      this.toastController?.show(error instanceof Error ? error.message : 'Failed to start export');
      return false;
    }
  }
}

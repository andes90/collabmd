import { getVaultFileKind, isMarkdownFilePath, supportsBacklinksForFilePath } from '../../../domain/file-kind.js';
import { copyTextToClipboard, revealDisclosureAncestors } from '../../browser-utils.js';
import { isPlainQuickSwitcherShortcut } from '../../domain/keyboard-shortcuts.js';
import { createFileRouteHash, isCollabMdHashRoute, isGitHashRouteType } from '../../domain/hash-routes.js';
import { attachBlockActions, bindPreviewEditing, hasPreviewSelection, startPreviewEdit, syncEditingLock } from './preview-editing.js';

const VERSION_RELOAD_TOAST_DURATION_MS = 0;
const PREVIEW_ROUTE_ANCHOR_STABILIZE_MS = 2000;
const PREVIEW_ROUTE_ANCHOR_MAX_APPLICATIONS = 8;
const PREVIEW_SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
const PREVIEW_CODE_COPY_ICON = `
  <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false">
    <rect x="8" y="8" width="11" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
  </svg>
`;
const PREVIEW_HEADING_LINK_ICON = `
  <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false">
    <path d="M10 13.5 14 9.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
    <path d="M9.35 7.55 10.6 6.3a4.2 4.2 0 0 1 5.95 5.95l-1.25 1.25" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
    <path d="m14.65 16.45-1.25 1.25a4.2 4.2 0 0 1-5.95-5.95L8.7 10.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
  </svg>
`;

async function initialize() {
  await this.hostedGateController?.initialize();
  this.initializeExportBridge?.();
  this.renderMarkdownToolbar?.();
  this.initializeVisualViewportBinding?.();
  this.themeController.initialize();
  this.previewRenderer.applyTheme(this.themeController.getTheme());
  this.outlineController.initialize();
  this.layoutController.initialize();
  this.scrollSyncController.initialize();
  this.fileExplorer.initialize();
  const explorerRefresh = this.fileExplorer.refresh();
  const initialRoute = this.navigation.getHashRoute();
  if (initialRoute.type === 'file' && isMarkdownFilePath(initialRoute.filePath)) {
    // Load code in parallel with the explorer. Opening still requires a valid vault path.
    void this.loadEditorSessionClass().catch(() => {});
    this.previewRenderer.renderExecutor.ensureWorker();
  }

  this.gitPanel.initialize();
  this.gitDiffView.initialize();
  this.fileHistoryView.initialize();
  this.commentsOverview?.initialize?.();
  this.initializePreviewLayoutObserver();
  this.syncIdentityManagementUi();
  this.syncCurrentUserName();
  this.syncCursorNamesToggle();
  this.syncWrapToggle();
  this.syncVimModeToggle();
  this.syncToolbarOverflowVisibility?.();
  this.syncFileHistoryButton({ mode: 'empty' });
  this.renderChat();
  this.elements.chatInput?.setAttribute('maxlength', String(this.lobbyChatMessageMaxLength));
  this.bindEvents();
  this.initializeSidebarResizer?.();
  this.restoreSidebarState();
  this.sidebarDrawerQuery?.addEventListener('change', () => this.restoreSidebarState());
  this.initializeVersionMonitoring();
  this.tabActivityLock.initialize();
  this.tabActivityLock.tryActivate();

  window.addEventListener('hashchange', () => this.workspaceRouteController.handleHashChange());
  const handleResize = this.createResizeHandler();
  window.addEventListener('resize', () => {
    handleResize();
    this.syncToolbarOverflowVisibility?.();
  });

  if (this.runtimeConfig?.gitEnabled !== false) {
    this.gitRepoAvailable = true;
    this.elements.gitSidebarTab?.classList.remove('hidden');
    this.elements.sidebarTabs?.classList.remove('hidden');
  }

  this.fileExplorerReadyPromise = explorerRefresh.then(() => {
    this.fileExplorerReady = true;
    void this.commentsOverview?.refresh?.();
    if (isGitHashRouteType(this.navigation.getHashRoute().type)) {
      void this.gitPanel.refresh({ force: false });
    }
    if (this.isTabActive) {
      return this.workspaceRouteController.handleHashChange();
    }
    return undefined;
  });

}

function initializeVersionMonitoring() {
  this.versionMonitor?.start();
}

function syncVisualViewportBounds() {
  const root = document.documentElement;
  const shell = this.elements.appShell;
  const viewport = window.visualViewport;
  if (!shell || !viewport) return;

  // Browser chrome moves while scrolling. Inheriting each measurement through
  // a large Markdown document forces a style recalculation on every frame.
  const height = `${Math.round(viewport.height)}px`;
  const keyboardOpen = viewport.scale === 1 && window.innerHeight - viewport.height > 120;
  shell.style.height = height;
  shell.style.top = `${Math.round(viewport.offsetTop)}px`;

  // Panels can use 100dvh unless the keyboard or zoom shrinks the visual viewport.
  root.toggleAttribute('data-keyboard-open', keyboardOpen);
  if (keyboardOpen || viewport.scale !== 1) root.style.setProperty('--app-viewport-height', height);
  else root.style.removeProperty('--app-viewport-height');

  cancelAnimationFrame(this.previewCaretFrame);
  if (keyboardOpen && this.session?.isEditingPreview?.()) {
    this.previewCaretFrame = requestAnimationFrame(() => this.session?.revealPreviewCaret());
  }
}

function initializeVisualViewportBinding() {
  this.syncVisualViewportBounds?.();

  const viewport = window.visualViewport;
  if (!viewport) {
    return;
  }

  const handler = () => this.syncVisualViewportBounds?.();
  viewport.addEventListener('resize', handler, { passive: true });
  viewport.addEventListener('scroll', handler, { passive: true });
  window.addEventListener('orientationchange', handler);
}

function promptForVersionReload(payload = null) {
  if (this._reloadPromptShown) {
    return;
  }

  this._reloadPromptShown = true;
  const packageVersion = String(payload?.build?.packageVersion ?? this.runtimeConfig?.build?.packageVersion ?? '').trim();
  const message = packageVersion
    ? `Version ${packageVersion} is available. Reload to update.`
    : 'A new version is available. Reload to update.';

  this.toastController.show(message, {
    actionLabel: 'Reload',
    dismissible: true,
    duration: VERSION_RELOAD_TOAST_DURATION_MS,
    onAction: () => window.location.reload(),
  });
}

function bindToolbarEvents() {
  const openQuickSwitcher = () => {
    void this.toggleQuickSwitcher();
    this.closeToolbarOverflowMenu?.();
  };

  this.elements.shareButton?.addEventListener('click', () => {
    void this.copyCurrentLink();
    this.closeToolbarOverflowMenu?.();
  });

  this.elements.toolbarSearchButton?.addEventListener('click', openQuickSwitcher);
  this.elements.searchFilesButton?.addEventListener('click', openQuickSwitcher);
  this.elements.fileOpenErrorSearch?.addEventListener('click', openQuickSwitcher);

  this.elements.exportHtmlButton?.addEventListener('click', () => {
    void this.handleExportRequest?.('html');
    this.closeToolbarOverflowMenu?.();
  });

  this.elements.exportDocxButton?.addEventListener('click', () => {
    void this.handleExportRequest?.('docx');
    this.closeToolbarOverflowMenu?.();
  });

  this.elements.exportPdfButton?.addEventListener('click', () => {
    void this.handleExportRequest?.('pdf');
    this.closeToolbarOverflowMenu?.();
  });

  this.elements.reviewFileChangesButton?.addEventListener('click', () => {
    this.handleGitDiffSelection(this.currentFilePath, {
      closeSidebarOnMobile: true,
      scope: 'all',
    });
  });

  this.elements.fileHistoryButton?.addEventListener('click', () => {
    const route = this.navigation.getHashRoute();
    if (route.type === 'git-file-preview') {
      this.handleGitFileHistorySelection(route.currentFilePath ?? route.filePath, { closeSidebarOnMobile: true });
      this.closeToolbarOverflowMenu?.();
      return;
    }

    this.handleGitFileHistorySelection(this.currentFilePath, { closeSidebarOnMobile: true });
    this.closeToolbarOverflowMenu?.();
  });

  this.elements.editNameButton?.addEventListener('click', () => {
    this.openDisplayNameDialog();
    this.closeToolbarOverflowMenu?.();
  });
}

function bindDialogEvents() {
  this.elements.displayNameCancel?.addEventListener('click', () => {
    this.handleDisplayNameCancel();
  });

  this.elements.gitCommitCancel?.addEventListener('click', () => {
    this.elements.gitCommitDialog?.close();
  });

  this.elements.gitResetCancel?.addEventListener('click', () => {
    this.elements.gitResetDialog?.close();
  });

  this.elements.gitResetSubmit?.addEventListener('click', () => {
    void this.handleGitResetSubmit();
  });

  this.elements.gitCommitDialog?.addEventListener('close', () => {
    if (this.elements.gitCommitInput) {
      this.elements.gitCommitInput.value = '';
    }
    if (this.elements.gitCommitSubmit) {
      this.elements.gitCommitSubmit.textContent = 'Commit included files';
    }
  });

  this.elements.gitResetDialog?.addEventListener('close', () => {
    this.pendingGitResetPath = null;
    if (this.elements.gitResetFileName) {
      this.elements.gitResetFileName.value = '';
    }
    if (this.elements.gitResetSubmit) {
      this.elements.gitResetSubmit.textContent = 'Reset file';
    }
  });

  this.elements.displayNameForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    this.handleDisplayNameSubmit();
  });

  this.elements.gitCommitForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    void this.handleGitCommitSubmit();
  });
}

function focusEditor(event) {
  event?.preventDefault?.();
  const container = this.elements.editorContainer;
  if (!container) return;

  const target = container.querySelector('.cm-content, iframe, [contenteditable="true"]') ?? container;
  if (target === container && !container.hasAttribute('tabindex')) {
    container.setAttribute('tabindex', '-1');
  }
  target.focus();
}

function isTextEntryElement(element) {
  return element instanceof HTMLElement
    && (element.isContentEditable || element.matches('input, textarea, select'));
}

function focusEditorAfterOpen(focusAtOpen) {
  // Phones would raise the on-screen keyboard; preview-only view hides the editor.
  if (this.layoutController.isMobileViewport() || this.layoutController.currentView === 'preview') return;

  // A removed opener returns focus to the body. Respect any other focus change.
  const active = document.activeElement;
  if (active && active !== document.body && active !== focusAtOpen) return;
  if (isTextEntryElement(active) || active?.closest('dialog[open], [role="dialog"]')) return;

  this.focusEditor();
}

function bindEvents() {
  const stopFollowing = () => this.stopFollowingUser?.();
  this.elements.editorContainer?.addEventListener('pointerdown', stopFollowing);
  this.elements.editorContainer?.addEventListener('keydown', stopFollowing);
  this.elements.editorContainer?.addEventListener('wheel', stopFollowing, { passive: true });
  this.elements.previewContainer?.addEventListener('pointerdown', stopFollowing);
  const cancelAnchorScroll = () => { this._pendingPreviewRouteAnchor = null; };
  this.elements.previewContainer?.addEventListener('wheel', () => {
    stopFollowing();
    cancelAnchorScroll();
  }, { passive: true });
  this.elements.previewContainer?.addEventListener('touchmove', cancelAnchorScroll, { passive: true });
  this.elements.previewContainer?.addEventListener('keydown', (event) => {
    if (!event.defaultPrevented && PREVIEW_SCROLL_KEYS.has(event.key)) cancelAnchorScroll();
    if (event.target === this.elements.previewContainer && event.key === 'Enter') {
      startPreviewEdit(this, event);
    }
  });
  this.elements.skipToEditor?.addEventListener('click', (event) => this.focusEditor(event));

  this.elements.emptyStateNewFileBtn?.addEventListener('click', () => {
    this.fileExplorer.actionController.openRootCreateMenu({
      anchor: this.elements.emptyStateNewFileBtn,
    });
  });

  this.elements.emptyStateSearchBtn?.addEventListener('click', () => {
    void this.toggleQuickSwitcher();
  });
  this.elements.presencePanel?.addEventListener('toggle', (event) => {
    this.presencePanelOpen = event.newState === 'open';
    this.renderAvatars?.();
    this.renderPresence?.();
  });

  this.elements.chatPanel?.addEventListener('toggle', (event) => {
    this.chatIsOpen = event.newState === 'open';
    if (this.chatIsOpen) {
      this.chatUnreadCount = 0;
    }
    this.renderChat?.({ messagesChanged: this.chatIsOpen, stickToBottom: this.chatIsOpen });
    if (this.chatIsOpen) {
      requestAnimationFrame(() => this.elements.chatInput?.focus());
    }
  });


  this.elements.chatNotificationButton?.addEventListener('click', () => {
    void this.handleChatNotificationToggle();
  });

  this.elements.chatNotificationMuteButton?.addEventListener('click', () => {
    this.toggleChatNotificationMute();
  });


  this.elements.chatForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    this.handleChatSubmit();
  });

  bindToolbarEvents.call(this);
  bindDialogEvents.call(this);

  this.elements.markdownToolbar?.addEventListener('mousedown', (event) => {
    // Losing focus on press moves the toolbar away before Safari sends click.
    if (document.documentElement.hasAttribute('data-keyboard-open')
      || this.session?.isEditingPreview?.()
      || hasPreviewSelection(this.elements.previewContent)) event.preventDefault();
  });

  this.elements.markdownToolbar?.addEventListener('click', (event) => {
    if (!this.session?.isEditingPreview?.() && hasPreviewSelection(this.elements.previewContent)) return;
    this.handleMarkdownToolbarClick?.(event);
  });

  this.elements.markdownToolbar?.addEventListener('keydown', (event) => {
    this.handleMarkdownToolbarKeydown?.(event);
  });

  this.elements.tabLockTakeoverButton?.addEventListener('click', () => {
    this.handleTabTakeover();
  });

  this.elements.toggleWrapButton?.addEventListener('click', () => {
    this.toggleLineWrapping();
  });

  this.elements.toggleCursorNamesButton?.addEventListener('click', () => {
    const visible = this.elements.editorContainer.classList.contains('hide-cursor-names');
    this.preferences.setCursorNamesVisible(visible);
    this.syncCursorNamesToggle(visible);
  });

  this.elements.toggleVimModeButton?.addEventListener('click', () => {
    this.toggleVimMode();
  });


  this.elements.editorFindButton?.addEventListener('click', () => {
    this.runEditorCommand?.('openSearch');
  });

  this.elements.editorFormatButton?.addEventListener('click', () => {
    void this.formatCurrentDocument();
  });


  this.elements.toolbarOverflowMenu?.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('button') : null;
    if (button && button !== this.elements.toggleVimModeButton && button !== this.elements.toggleCursorNamesButton) {
      this.closeToolbarOverflowMenu();
    }
  });

  this.elements.toolbarOverflowMenu?.addEventListener('toggle', (event) => {
    if (event.newState === 'closed') {
      this.elements.toolbarOverflowMenu.querySelectorAll('details[open]').forEach((detail) => {
        detail.removeAttribute('open');
      });
    }
  });

  bindPreviewEditing(this);

  this.elements.sidebarToggle?.addEventListener('click', () => {
    this.closeToolbarOverflowMenu();
    this.toggleSidebar();
  });

  this.elements.sidebar?.addEventListener('keydown', (event) => this.handleSidebarDrawerKeydown(event));

  this.elements.sidebarClose?.addEventListener('click', () => {
    this.closeSidebarOnMobile();
  });

  this.elements.sidebarBackdrop?.addEventListener('click', () => {
    this.closeSidebarOnMobile();
  });

  this.elements.filesSidebarTab?.addEventListener('click', () => {
    this.setSidebarTab('files');
  });

  this.elements.gitSidebarTab?.addEventListener('click', () => {
    if (!this.gitRepoAvailable) {
      return;
    }
    this.setSidebarTab('git');
  });

  this.elements.commentsSidebarTab?.addEventListener('click', () => {
    this.setSidebarTab('comments');
  });

  this.elements.sidebarTabs?.addEventListener('keydown', (event) => {
    this.handleSidebarTabsKeydown(event);
  });


  document.addEventListener('keydown', (event) => {
    this.handleDocumentKeydown(event);
  }, { capture: true });
}


function handleDocumentKeydown(event) {
  if (event.key === 'Escape') {
    const chrome = this.previewRenderer?.diagramChrome;
    const active = chrome?.syncActiveShell?.();
    if (active) {
      chrome.cancelActiveShell(active.matches('.mermaid-shell') ? 'mermaid' : 'plantuml');
      active.querySelector('[aria-label="Maximize diagram"]')?.focus({ preventScroll: true });
      return;
    }
    this.stopFollowingUser?.();
  }


  if (isPlainQuickSwitcherShortcut(event)) {
    event.preventDefault();
    event.stopPropagation();
    void this.toggleQuickSwitcher();
  }
}

function normalizeFragmentTargetId(rawTarget = '') {
  const normalizedTarget = String(rawTarget ?? '').trim();
  if (!normalizedTarget) {
    return '';
  }

  try {
    return decodeURIComponent(normalizedTarget);
  } catch {
    return normalizedTarget;
  }
}

function scrollPreviewToTarget(previewContainer, target, { behavior = 'smooth' } = {}) {
  if (!previewContainer || !target) {
    return;
  }

  revealDisclosureAncestors(target);
  const previewRect = previewContainer.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const nextScrollTop = previewContainer.scrollTop + (targetRect.top - previewRect.top);
  previewContainer.scrollTo({
    behavior,
    top: Math.max(nextScrollTop, 0),
  });
}

function getHeadingLinkLabel(heading) {
  return heading.dataset.previewHeadingLabel ?? heading.textContent.replace(/\s+/gu, ' ').trim();
}

function nowMs() {
  return globalThis.performance?.now?.() ?? Date.now();
}

function navigatePreviewHeading(target, headingId, { behavior = 'auto' } = {}) {
  if (!(target instanceof HTMLElement) || !headingId) {
    return false;
  }

  const handledByOutlineNavigation = this.outlineController?.navigateToHeading?.(target, headingId, { behavior });
  if (handledByOutlineNavigation) {
    return true;
  }

  const previewContainer = this.elements.previewContainer ?? document.getElementById('previewContainer');
  if (!previewContainer) {
    return false;
  }

  this.scrollSyncController?.suspendSync?.(250);
  scrollPreviewToTarget(previewContainer, target, { behavior });
  this.attachPreviewHeadingControls?.(target);

  const sourceLine = Number.parseInt(target.getAttribute('data-source-line') || '', 10);
  if (Number.isFinite(sourceLine)) {
    this.session?.scrollToLine?.(sourceLine, 0);
  }

  return true;
}

function createPreviewHeadingLinkUrl(anchorId) {
  if (!this.currentFilePath || !anchorId) {
    return '';
  }

  // pi-lens-ignore: unchecked-throwing-call-js
  const url = new URL(window.location.href);
  url.hash = createFileRouteHash(this.currentFilePath, {
    anchor: anchorId,
    drawioMode: this.currentDrawioMode ?? null,
  });
  return url.toString();
}

async function copyPreviewHeadingLink(anchorId) {
  const url = this.createPreviewHeadingLinkUrl(anchorId);
  if (!url) {
    this.toastController.show('Failed to copy section link');
    return;
  }

  try {
    await copyTextToClipboard(url);
    this.toastController.show('Section link copied');
  } catch {
    this.toastController.show('Failed to copy section link');
  }
}

async function copyPreviewCodeBlock(button) {
  const code = button?.closest('pre')?.querySelector(':scope > code');
  if (!(code instanceof HTMLElement)) {
    return;
  }

  try {
    await copyTextToClipboard(this.session?.getPreviewCode?.(code) ?? code.textContent);
    this.toastController.show('Code copied');
  } catch {
    this.toastController.show('Failed to copy code');
  }
}


function syncHeadingFoldButtonState(heading, button) {
  if (!(heading instanceof HTMLElement) || !(button instanceof HTMLButtonElement)) {
    return;
  }

  const headingLabel = getHeadingLinkLabel(heading);
  const collapsed = heading.dataset.previewHeadingCollapsed === 'true';
  heading.setAttribute('aria-expanded', String(!collapsed));
  button.setAttribute('aria-expanded', String(!collapsed));
  button.setAttribute('aria-label', `${collapsed ? 'Expand' : 'Collapse'} ${headingLabel}`);
  button.setAttribute('title', `${collapsed ? 'Expand' : 'Collapse'} section`);
}

function attachPreviewHeadingControls(heading) {
  if (!(heading instanceof HTMLElement) || !/^H[1-6]$/.test(heading.tagName)) {
    return;
  }

  heading.dataset.previewHeadingLabel ??= getHeadingLinkLabel(heading);
  let foldButton = heading.querySelector(':scope > .preview-heading-fold-button');
  if (!foldButton) {
    foldButton = document.createElement('button');
    foldButton.type = 'button';
    foldButton.className = 'ui-icon-button preview-heading-fold-button';
    heading.prepend(foldButton);
  }
  syncHeadingFoldButtonState(heading, foldButton);

  let linkButton = heading.querySelector(':scope > .preview-heading-link-button');
  if (!heading.id) {
    linkButton?.remove();
    return;
  }
  if (!linkButton) {
    linkButton = document.createElement('button');
    linkButton.type = 'button';
    linkButton.className = 'ui-icon-button preview-heading-link-button';
    // pi-lens-ignore: no-inner-html-js
    linkButton.innerHTML = PREVIEW_HEADING_LINK_ICON;
    heading.append(linkButton);
  }
  linkButton.dataset.previewHeadingAnchor = heading.id;
  linkButton.setAttribute('aria-label', `Copy link to ${getHeadingLinkLabel(heading)}`);
  linkButton.title = 'Copy link to this section';
}

function attachPreviewCodeCopyButton(pre) {
  if (!pre.querySelector(':scope > code') || pre.querySelector(':scope > .preview-code-copy-button')) return;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'ui-button ui-button--secondary ui-button--compact preview-code-copy-button';
  button.setAttribute('aria-label', 'Copy code');
  button.title = 'Copy code';
  // pi-lens-ignore: no-inner-html-js
  button.innerHTML = `${PREVIEW_CODE_COPY_ICON}<span data-preview-code-copy-label>Copy</span>`;
  pre.append(button);
}

function syncPreviewControls() {
  const previewContent = this.elements.previewContent;
  previewContent?.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach(attachPreviewHeadingControls);
  previewContent?.querySelectorAll('pre').forEach(attachPreviewCodeCopyButton);
  if (!this._staticPreviewDocument) attachBlockActions(this.previewRenderer?.renderHost, this);
  syncEditingLock(this);
  applyPreviewHeadingFolds(previewContent);
}

function applyPreviewHeadingFolds(previewContent) {
  const parents = new Set(Array.from(previewContent?.querySelectorAll?.('h1, h2, h3, h4, h5, h6') ?? [])
    .map((heading) => heading.parentElement)
    .filter(Boolean));

  parents.forEach((parent) => {
    const collapsedLevels = [];
    Array.from(parent.children).forEach((child) => {
      const level = /^H([1-6])$/.exec(child.tagName)?.[1];
      if (level) {
        const headingLevel = Number(level);
        while (collapsedLevels.at(-1) >= headingLevel) {
          collapsedLevels.pop();
        }
        child.hidden = collapsedLevels.length > 0;
        if (child.dataset.previewHeadingCollapsed === 'true') {
          collapsedLevels.push(headingLevel);
        }
      } else {
        child.hidden = collapsedLevels.length > 0;
      }
    });
  });
}

function unfoldPreviewHeading(target) {
  if (!(target instanceof HTMLElement) || !/^H[1-6]$/.test(target.tagName)) {
    return false;
  }

  const collapsedHeadings = [];
  let ancestorLevel = Number(target.tagName[1]) + 1;
  for (let heading = target; heading; heading = heading.previousElementSibling) {
    const level = Number(/^H([1-6])$/.exec(heading.tagName)?.[1]);
    if (!level || level >= ancestorLevel) {
      continue;
    }

    ancestorLevel = level;
    if (heading.dataset.previewHeadingCollapsed === 'true') {
      collapsedHeadings.push(heading);
    }
  }

  if (collapsedHeadings.length === 0) {
    return false;
  }

  collapsedHeadings.forEach((heading) => delete heading.dataset.previewHeadingCollapsed);
  this.syncPreviewHeadingFoldButtons();
  this.scrollSyncController?.invalidatePreviewBlocks?.();
  this.schedulePreviewLayoutSync?.({ delayMs: 0 });
  this.refreshCommentUiLayout?.();
  return true;
}

function syncPreviewHeadingFoldButtons() {
  const headings = this.elements.previewContent?.querySelectorAll?.('h1, h2, h3, h4, h5, h6') ?? [];

  Array.from(headings).forEach((heading) => {
    if (!(heading instanceof HTMLElement)) {
      return;
    }

    const collapsed = heading.dataset.previewHeadingCollapsed === 'true';
    heading.setAttribute('aria-expanded', String(!collapsed));
    const button = heading.querySelector(':scope > .preview-heading-fold-button');
    if (button instanceof HTMLButtonElement) {
      syncHeadingFoldButtonState(heading, button);
    }
  });

  applyPreviewHeadingFolds(this.elements.previewContent);
}

function requestPreviewRouteAnchor(anchorId, filePath = this.currentFilePath) {
  const normalizedAnchor = String(anchorId ?? '').trim();
  this._pendingPreviewRouteAnchor = normalizedAnchor
    ? {
      applied: false,
      appliedCount: 0,
      anchorId: normalizedAnchor,
      filePath: filePath ?? this.currentFilePath ?? null,
      stabilizeUntil: null,
    }
    : null;

  if (!this._pendingPreviewRouteAnchor) {
    return false;
  }

  return this.applyPendingPreviewRouteAnchor({ behavior: 'auto', clearMissing: false });
}

function applyPendingPreviewRouteAnchor({ allowExpired = false, behavior = 'auto', clearMissing = false } = {}) {
  const pendingAnchor = this._pendingPreviewRouteAnchor;
  if (!pendingAnchor) {
    return false;
  }

  if (!allowExpired && pendingAnchor.applied && pendingAnchor.stabilizeUntil <= nowMs()) {
    this._pendingPreviewRouteAnchor = null;
    return false;
  }

  if (pendingAnchor.filePath && this.currentFilePath && pendingAnchor.filePath !== this.currentFilePath) {
    return false;
  }

  const target = document.getElementById(pendingAnchor.anchorId);
  if (!(target instanceof HTMLElement) || !this.elements.previewContent?.contains(target)) {
    if (!pendingAnchor.applied && clearMissing && pendingAnchor.filePath && pendingAnchor.filePath === this.currentFilePath) {
      this._pendingPreviewRouteAnchor = null;
    }
    return false;
  }

  if (!this.navigatePreviewHeading(target, pendingAnchor.anchorId, { behavior })) {
    return false;
  }

  if (!pendingAnchor.applied) pendingAnchor.stabilizeUntil = nowMs() + PREVIEW_ROUTE_ANCHOR_STABILIZE_MS;
  pendingAnchor.applied = true;
  pendingAnchor.appliedCount = (pendingAnchor.appliedCount ?? 0) + 1;
  if (pendingAnchor.appliedCount >= PREVIEW_ROUTE_ANCHOR_MAX_APPLICATIONS) {
    this._pendingPreviewRouteAnchor = null;
  }
  return true;
}

function handlePreviewContentClick(event) {
  if (!(event.target instanceof Element)) {
    return;
  }

  const foldButton = event.target.closest('button.preview-heading-fold-button');
  const heading = foldButton?.closest('h1, h2, h3, h4, h5, h6');
  if (foldButton instanceof HTMLButtonElement && heading instanceof HTMLElement) {
    event.preventDefault();
    heading.dataset.previewHeadingCollapsed = String(heading.dataset.previewHeadingCollapsed !== 'true');
    this.syncPreviewHeadingFoldButtons();
    this.session?.refreshPreviewCursors?.();
    this.scrollSyncController?.invalidatePreviewBlocks?.();
    this.schedulePreviewLayoutSync?.({ delayMs: 0 });
    this.refreshCommentUiLayout?.();
    return;
  }

  const codeCopyButton = event.target.closest('button.preview-code-copy-button');
  if (codeCopyButton instanceof HTMLButtonElement) {
    event.preventDefault();
    void this.copyPreviewCodeBlock(codeCopyButton);
    return;
  }

  const headingLinkButton = event.target.closest('button.preview-heading-link-button[data-preview-heading-anchor]');
  if (headingLinkButton instanceof HTMLButtonElement) {
    event.preventDefault();
    void this.copyPreviewHeadingLink(headingLinkButton.dataset.previewHeadingAnchor || '');
    return;
  }

  const wikiLink = event.target.closest('a.wiki-link[data-wiki-target]');
  if (wikiLink) {
    event.preventDefault();
    this.wikiLinkFileController.handleWikiLinkClick(wikiLink.dataset.wikiTarget);
    return;
  }

  const anchorLink = event.target.closest('a[href]');
  const href = anchorLink?.getAttribute('href')?.trim() || '';
  if (anchorLink && href.startsWith('#') && !isCollabMdHashRoute(href)) {
    event.preventDefault();

    if (href === '#' || href.toLowerCase() === '#top') {
      this.scrollSyncController?.suspendSync?.(250);
      const previewContainer = this.elements.previewContainer ?? document.getElementById('previewContainer');
      previewContainer?.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    const targetId = normalizeFragmentTargetId(href.slice(1));
    if (!targetId) {
      return;
    }

    const target = document.getElementById(targetId);
    if (!target || !this.elements.previewContent?.contains(target)) {
      return;
    }

    this.navigatePreviewHeading(target, targetId, { behavior: 'smooth' });
    return;
  }

  if (this.visualEditingLocked || this._staticPreviewDocument) return;
  const taskItem = event.target.closest('input[data-task-checkbox]')?.closest('.task-list-item[data-source-line]');
  if (!taskItem) return;
  event.preventDefault();

  const sourceLine = Number.parseInt(taskItem.getAttribute('data-source-line') || '', 10);
  if (!Number.isFinite(sourceLine)) {
    return;
  }

  this.session?.toggleTaskListItem?.(sourceLine);
}

function placeMobileActions(elements, mobile) {
  const { mobileActions, sidebarToggle, toolbarSearchButton, mobileViewToggle, outlineToggle } = elements;
  if (!mobileActions || mobile === mobileActions.contains(sidebarToggle)) return;

  if (mobile) {
    mobileActions.append(sidebarToggle, toolbarSearchButton, mobileViewToggle, outlineToggle);
  } else {
    elements.activeFileName.parentElement.before(sidebarToggle);
    elements.toolbarViewToggle.before(toolbarSearchButton);
    elements.toolbarDiffBadge.parentElement.before(mobileViewToggle);
    elements.commentsToggleButton.after(outlineToggle);
  }
  sidebarToggle.setAttribute('aria-label', mobile ? 'Files' : 'Toggle sidebar');
}

function syncToolbarOverflowVisibility() {
  const toggle = this.elements.toolbarOverflowToggle;
  if (!toggle) {
    return;
  }

  toggle.classList.remove('hidden');
  toggle.hidden = false;
  toggle.setAttribute('aria-hidden', 'false');

  placeMobileActions(this.elements, this.mobileBreakpointQuery.matches);
  const { reviewFileChangesButton, mobileViewToggle, toolbarOverflowMenu, shareButton } = this.elements;
  if (shareButton && toolbarOverflowMenu) {
    if (this.mobileBreakpointQuery.matches) {
      if (shareButton.parentElement !== toolbarOverflowMenu) toolbarOverflowMenu.prepend(shareButton);
    } else if (shareButton.nextElementSibling !== toggle) {
      toggle.before(shareButton);
    }
  }
  if (reviewFileChangesButton && mobileViewToggle && toolbarOverflowMenu) {
    const parent = this.mobileBreakpointQuery.matches ? toolbarOverflowMenu : mobileViewToggle.parentElement;
    if (reviewFileChangesButton.parentElement !== parent) {
      parent.prepend(reviewFileChangesButton);
    }
  }
}

function closeToolbarOverflowMenu() {
  if (this.elements.toolbarOverflowMenu?.matches(':popover-open')) {
    this.elements.toolbarOverflowMenu.hidePopover();
  }
}

function handleThemeChange(theme) {
  this.previewRenderer.applyTheme(theme);
  if (
    this.currentFilePath
    && !this.isExcalidrawFile(this.currentFilePath)
    && !this.isCanvasFile?.(this.currentFilePath)
    && !this.isImageFile?.(this.currentFilePath)
    && !this.isPdfFile?.(this.currentFilePath)
    && !this.isStructurizrWorkspaceFile?.(this.currentFilePath)
  ) {
    this.previewRenderer.queueRender();
  }
  this.session?.applyTheme(theme);
  this.excalidrawEmbed.updateTheme(theme);
  this.canvasEmbed?.updateTheme(theme);
  this.drawioEmbed.updateTheme(theme);
  this.pdfPreview?.setTheme(theme);
}

function handleConnectionChange(state) {
  this.connectionState = state;
  this.renderPresence();
  this.renderChat({ messagesChanged: false });

  if (state.unreachable && !this.connectionHelpShown) {
    this.connectionHelpShown = true;
    this.toastController.show(`Cannot reach server at ${state.wsBaseUrl}`, 6000);
  }
}

function toggleLineWrapping() {
  const currentState = this.session?.isLineWrappingEnabled() ?? this.getStoredLineWrapping();
  const nextState = !currentState;

  this.session?.setLineWrapping(nextState);
  this.preferences.setLineWrappingEnabled(nextState);
  this.syncWrapToggle(nextState);
  this.session?.requestMeasure();
  this.scrollSyncController.syncPreviewToEditor();
}

function getStoredLineWrapping() {
  return this.preferences.getLineWrappingEnabled();
}

async function formatCurrentDocument() {
  const button = this.elements.editorFormatButton;
  button?.setAttribute('disabled', '');

  try {
    const result = await this.session?.formatDocument?.(this.currentFilePath);
    const messages = {
      changed: 'Document changed while formatting. Try again.',
      formatted: getVaultFileKind(this.currentFilePath) === 'plantuml'
        ? 'PlantUML indentation applied'
        : 'Document formatted',
      unchanged: 'Document is already formatted',
      unsupported: 'Formatting is unavailable for this file type',
    };
    this.toastController.show(messages[result] ?? messages.unsupported);
  } catch (error) {
    this.toastController.show(`Formatting failed: ${error?.message || 'Unknown error'}`, 5000);
  } finally {
    button?.removeAttribute('disabled');
  }
}

function toggleVimMode() {
  const currentState = this.session?.isVimModeEnabled?.() ?? this.getStoredVimMode();
  const nextState = !currentState;

  this.session?.setVimMode?.(nextState);
  this.preferences.setVimModeEnabled(nextState);
  this.syncVimModeToggle(nextState);
}

function getStoredVimMode() {
  return this.preferences.getVimModeEnabled();
}

function syncVimModeToggle(state) {
  const enabled = state ?? this.session?.isVimModeEnabled?.() ?? this.getStoredVimMode();
  const label = this.elements.vimModeToggleLabel;
  const button = this.elements.toggleVimModeButton;
  const nextLabel = enabled ? 'On' : 'Off';
  if (label) label.textContent = nextLabel;
  if (button) {
    button.setAttribute('aria-label', `${enabled ? 'Disable' : 'Enable'} Vim keybindings`);
    button.setAttribute('title', `${enabled ? 'Disable' : 'Enable'} Vim keybindings`);
    button.setAttribute('aria-pressed', String(enabled));
  }
}

function syncCursorNamesToggle(visible = this.preferences.getCursorNamesVisible()) {
  this.elements.editorContainer?.classList.toggle('hide-cursor-names', !visible);
  this.elements.previewContent?.classList.toggle('hide-cursor-names', !visible);
  const label = this.elements.cursorNamesToggleLabel;
  if (label) label.textContent = visible ? 'On' : 'Off';
  const button = this.elements.toggleCursorNamesButton;
  button?.setAttribute('aria-pressed', String(visible));
  button?.setAttribute('aria-label', `${visible ? 'Hide' : 'Show'} cursor names`);
  button?.setAttribute('title', `${visible ? 'Hide' : 'Show'} cursor names`);
}

function syncWrapToggle(state) {
  const enabled = state ?? this.session?.isLineWrappingEnabled() ?? this.getStoredLineWrapping();
  const label = this.elements.wrapToggleLabel;
  const button = this.elements.toggleWrapButton;
  const nextLabel = enabled ? 'Wrap on' : 'Wrap off';
  if (label) label.textContent = nextLabel;
  if (button) {
    button.title = enabled ? 'Disable line wrap' : 'Enable line wrap';
    button.setAttribute('aria-label', `${nextLabel}. ${button.title}`);
    button.setAttribute('aria-pressed', String(enabled));
  }
}

function scheduleBacklinkRefresh() {
  clearTimeout(this._backlinkRefreshTimer);
  this._backlinkRefreshTimer = setTimeout(() => {
    if (supportsBacklinksForFilePath(this.currentFilePath)) {
      this.backlinksPanel.load(this.currentFilePath);
    }
  }, 2000);
}

// Export captures the buffer at click time, before the popup loads. Wait for
// either the saved note or initial live sync, even when the note is empty.
function setExportLoading(elements, loading) {
  for (const button of [elements.exportHtmlButton, elements.exportDocxButton, elements.exportPdfButton]) {
    button?.toggleAttribute('disabled', loading);
  }
}

function showEditorLoading() {
  setExportLoading(this.elements, true);
  if (!this.elements.editorContainer) return;
  this.elements.editorContainer.classList.add('is-loading-editor');
  this.elements.editorContainer.innerHTML = `
      <div class="editor-loading" id="editorLoading" role="status" aria-live="polite" aria-label="Loading file…">
        <div class="skeleton-line skeleton-line--title skeleton-line--break"></div>
        <div class="skeleton-line skeleton-line--full"></div>
        <div class="skeleton-line skeleton-line--ninety"></div>
        <div class="skeleton-line skeleton-line--ninety-five"></div>
        <div class="skeleton-line skeleton-line--eighty"></div>
      </div>`;
}

function hideEditorLoading() {
  setExportLoading(this.elements, false);
  if (!this.elements.editorContainer) return;
  this.elements.editorContainer.classList.remove('is-loading-editor');
  this.elements.editorContainer.querySelector('#editorLoading')?.remove();
}

function clearInitialFileBootstrap() {
  document.documentElement.removeAttribute('data-initial-file-requested');
}

export const uiFeatureShellMethods = {
  applyPendingPreviewRouteAnchor,
  attachPreviewCodeCopyButton,
  attachPreviewHeadingControls,
  bindEvents,
  clearInitialFileBootstrap,
  closeToolbarOverflowMenu,
  copyPreviewCodeBlock,
  copyPreviewHeadingLink,
  createPreviewHeadingLinkUrl,
  focusEditor,
  focusEditorAfterOpen,
  formatCurrentDocument,
  getStoredLineWrapping,
  getStoredVimMode,
  handleConnectionChange,
  handleDocumentKeydown,
  handlePreviewContentClick,
  handleThemeChange,
  hideEditorLoading,
  initialize,
  initializeVisualViewportBinding,
  initializeVersionMonitoring,
  isPlainQuickSwitcherShortcut,
  navigatePreviewHeading,
  promptForVersionReload,
  requestPreviewRouteAnchor,
  scheduleBacklinkRefresh,
  showEditorLoading,
  syncPreviewHeadingFoldButtons,
  syncPreviewControls,
  syncVisualViewportBounds,
  syncToolbarOverflowVisibility,
  syncVimModeToggle,
  syncCursorNamesToggle,
  syncWrapToggle,
  toggleLineWrapping,
  unfoldPreviewHeading,
  toggleVimMode,
};

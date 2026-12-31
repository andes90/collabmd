import { MermaidPreviewHydrator } from './mermaid-preview-hydrator.js';
import { PlantUmlPreviewHydrator } from './plantuml-preview-hydrator.js';
import { DiagramChrome } from './diagram-chrome.js';
import { PreviewRenderExecutor } from './preview-render-executor.js';
import { getRenderProfile, isLargeDocumentStats } from './preview-render-profile.js';
import { cancelIdleRender, IDLE_RENDER_TIMEOUT_MS, requestIdleRender } from './preview-diagram-utils.js';
import { resolveApiUrl } from '../domain/runtime-paths.js';

// Compare the full compiler output. A local edit can change links,
// heading IDs or block boundaries elsewhere in the document.
function updateParagraph(host, previous, html) {
  if (!previous || previous === html) return false;
  let offset = 0;
  while (offset < previous.length && previous[offset] === html[offset]) offset++;
  const start = previous.lastIndexOf('\n', offset - 1) + 1;
  const end = previous.indexOf('\n', offset);
  const nextEnd = html.indexOf('\n', offset);
  if (end < 0 || nextEnd < 0 || previous.slice(end) !== html.slice(nextEnd)) return false;

  // Only a complete, single-line paragraph with ordinary inline formatting
  // can be patched. Leave embedded content and structural changes to a full render.
  const paragraph = /^<p data-source-line="(\d+)" data-source-line-end="\1">((?:[^<]|<\/?(?:strong|em|s|code)>)*)<\/p>$/u;
  const before = paragraph.exec(previous.slice(start, end));
  const after = paragraph.exec(html.slice(start, nextEnd));
  if (!before || !after || before[1] !== after[1]) return false;
  const block = host.querySelector(`:scope > p[data-source-line="${before[1]}"]`);
  if (!block) return false;
  block.innerHTML = after[2];
  return true;
}

export class PreviewRenderScheduler {
  constructor({ getRenderProfileFn = getRenderProfile } = {}) {
    this.getRenderProfileFn = getRenderProfileFn;
    this.frameId = null;
    this.idleId = null;
    this.timeoutId = null;
  }

  queue({ initialRender = false, markdownText, onRenderRequested, renderVersion }) {
    const renderProfile = this.getRenderProfileFn(markdownText, { initialRender });
    this.cancel();

    // The worker can compile the first preview while the editor mounts.
    if (initialRender && !renderProfile.deferUntilIdle && renderProfile.debounceMs === 0) {
      onRenderRequested?.(markdownText, renderVersion);
      return;
    }

    const scheduleFrame = () => {
      this.frameId = requestAnimationFrame(() => {
        this.frameId = null;
        this.timeoutId = null;
        onRenderRequested?.(markdownText, renderVersion);
      });
    };

    this.timeoutId = setTimeout(() => {
      if (renderProfile.deferUntilIdle) {
        this.idleId = requestIdleRender(() => {
          this.idleId = null;
          scheduleFrame();
        }, IDLE_RENDER_TIMEOUT_MS);
        return;
      }
      scheduleFrame();
    }, renderProfile.debounceMs);
  }

  cancel() {
    clearTimeout(this.timeoutId);
    if (this.frameId) cancelAnimationFrame(this.frameId);
    cancelIdleRender(this.idleId);
    this.frameId = null;
    this.idleId = null;
    this.timeoutId = null;
  }

  destroy() {
    this.cancel();
  }
}

export class PreviewRenderer {
  constructor({
    getContent,
    getFileList,
    getPreviewVisible = null,
    getSourceFilePath,
    getSubpath = null,
    getTheme = null,
    getWikiLinkAutoCreate = null,
    loadFileSource = null,
    onAfterRenderCommit,
    onBeforeRenderCommit,
    onPreviewLayoutChange,
    onRenderComplete,
    outlineController,
    plantUmlRenderClient = null,
    previewContainer,
    previewElement,
    setActionIcon = null,
    toastController = null,
  }) {
    this.getContent = getContent;
    this.getFileList = getFileList;
    this.getPreviewVisible = getPreviewVisible;
    this.getSourceFilePath = getSourceFilePath;
    this.getSubpath = getSubpath;
    this.getTheme = getTheme;
    this.getWikiLinkAutoCreate = getWikiLinkAutoCreate;
    this.loadFileSource = loadFileSource;
    this.onAfterRenderCommit = onAfterRenderCommit;
    this.onBeforeRenderCommit = onBeforeRenderCommit;
    this.onPreviewLayoutChange = onPreviewLayoutChange;
    this.onRenderComplete = onRenderComplete;
    this.outlineController = outlineController;
    this.plantUmlRenderClient = plantUmlRenderClient;
    this.previewContainer = previewContainer;
    this.previewElement = previewElement;
    this.toastController = toastController;
    this.renderHost = null;
    this.disclosureDefaults = new WeakMap();

    this.pendingRenderVersion = 0;
    this.activeRenderVersion = 0;
    this.readyRenderVersion = 0;
    this.currentStats = null;
    this.isLargeDocument = false;
    this.hydrationPaused = false;
    this.frontmatterCollapsed = false;
    this.previewRenderStale = false;

    this.handlePreviewClick = (event) => {
      const frontmatterToggle = event.target.closest('.frontmatter-toggle');
      if (frontmatterToggle) {
        event.preventDefault();
        this.frontmatterCollapsed = !this.frontmatterCollapsed;
        this.applyFrontmatterState();
        this.handleFrontmatterLayoutChange();
        return;
      }

      const mermaidButton = event.target.closest('.mermaid-placeholder-btn');
      if (mermaidButton) {
        const shell = mermaidButton.closest('.mermaid-shell');
        if (!shell) {
          return;
        }

        event.preventDefault();
        if (mermaidButton.closest('.diagram-preview-error-card')) {
          this.mermaidHydrator.retryShell(shell);
        } else {
          this.mermaidHydrator.enqueueShell(shell, { prioritize: true });
        }
        return;
      }

      const plantUmlButton = event.target.closest('.plantuml-placeholder-btn');
      if (plantUmlButton) {
        const shell = plantUmlButton.closest('.plantuml-shell');
        if (!shell) {
          return;
        }

        event.preventDefault();
        if (plantUmlButton.closest('.diagram-preview-error-card')) {
          this.plantUmlHydrator.retryShell(shell);
        } else {
          this.plantUmlHydrator.enqueueShell(shell, { prioritize: true });
        }
      }
    };

    this.handleWindowResize = () => {
      this.scheduleActiveMermaidRefit();
      this.scheduleActivePlantUmlRefit();
    };

    this.diagramChrome = new DiagramChrome({
      setActionIcon,
      toastController,
    });
    this.mermaidHydrator = new MermaidPreviewHydrator(this, {
      loadFileSource,
    });
    this.plantUmlHydrator = new PlantUmlPreviewHydrator(this, {
      loadFileSource,
      renderClient: plantUmlRenderClient,
    });
    this.renderScheduler = new PreviewRenderScheduler();
    this.renderExecutor = new PreviewRenderExecutor({
      attachmentApiPath: resolveApiUrl('/attachment'),
      getFileList: () => this.getFileList?.() ?? [],
      getSourceFilePath: () => this.getSourceFilePath?.() ?? '',
      getWikiLinkAutoCreate: () => this.getWikiLinkAutoCreate?.() ?? true,
    });

    this.previewElement?.addEventListener('click', this.handlePreviewClick);
    window.addEventListener('resize', this.handleWindowResize);
    this.setPhase('ready');
  }

  ensureRenderHost() {
    if (!this.previewElement) {
      return null;
    }

    if (this.renderHost?.isConnected && this.previewElement.contains(this.renderHost)) {
      return this.renderHost;
    }

    let renderHost = this.previewElement.querySelector('[data-preview-render-host="true"]');
    if (!renderHost) {
      renderHost = document.createElement('div');
      renderHost.dataset.previewRenderHost = 'true';
      this.previewElement.appendChild(renderHost);
    }

    this.renderHost = renderHost;
    this.renderedHtml = null;
    return this.renderHost;
  }

  normalizePreviewChildren(renderHost = this.renderHost) {
    if (!this.previewElement) {
      return;
    }

    Array.from(this.previewElement.children).forEach((child) => {
      if (
        child === renderHost || child.contains?.(renderHost)
        || child.dataset.drawioOverlayRoot === 'true'
        || child.dataset.excalidrawOverlayRoot === 'true'
        || child.dataset.videoOverlayRoot === 'true'
      ) {
        return;
      }

      child.remove();
    });
  }

  getReservedPreviewHeight() {
    const currentRenderHeight = this.renderHost?.getBoundingClientRect?.().height ?? 0;
    const containerHeight = this.previewContainer?.clientHeight ?? 0;
    return Math.max(Math.round(currentRenderHeight), Math.round(containerHeight), 320);
  }

  resetDocument() {
    this.renderedMarkdown = null;
    this.renderedHtml = null;
    this.renderScheduler.cancel();
    this.mermaidHydrator.cancelHydration();
    this.plantUmlHydrator.cancelHydration();
    this.mermaidHydrator.clearPreservedShells();
    this.plantUmlHydrator.clearPreservedShells();
    this.diagramChrome.clearActiveShell();
    this.onBeforeRenderCommit?.(this.previewElement);
    this.pendingRenderVersion += 1;
    this.activeRenderVersion = this.pendingRenderVersion;
    this.readyRenderVersion = 0;
    this.currentStats = null;
    this.isLargeDocument = false;
    this.frontmatterCollapsed = false;
    if (this.renderExecutor.hasPendingJob()) {
      this.renderExecutor.reset('Document changed');
    }
  }

  beginDocumentLoad() {
    this.resetDocument();
    const renderHost = this.ensureRenderHost();
    this.normalizePreviewChildren(renderHost);
    const shell = document.createElement('div');
    shell.className = 'preview-shell';
    // Only an existing document needs its scroll space preserved. Measuring
    // an empty host would force layout before the note connection starts.
    if (renderHost?.hasChildNodes()) {
      const height = `${this.getReservedPreviewHeight()}px`;
      renderHost.style.minHeight = height;
      shell.style.minHeight = height;
      renderHost.replaceChildren();
    }
    shell.textContent = 'Rendering preview…';
    renderHost?.append(shell);
    this.setPhase('shell');
  }

  applyTheme(theme) {
    this.mermaidHydrator.applyTheme(theme);
  }
  markStale() {
    this.previewRenderStale = true;
    this.renderScheduler.cancel();
  }

  preload() {
    if (!(this.getPreviewVisible?.() ?? true)) return;
    this.renderExecutor.ensureWorker();
    this.loadPreviewStyles().catch(() => {
      // A failed speculative request should not prevent the first render from retrying.
      this._deferredPreviewStylesPromise = null;
    });
  }

  loadPreviewStyles() {
    this._deferredPreviewStylesPromise ??= import('../styles/deferred-preview.css').then(() => {
      this.applyTheme(this.getTheme?.() ?? 'dark');
    });
    return this._deferredPreviewStylesPromise;
  }

  queueRender({ immediate = false } = {}) {
    if (!(this.getPreviewVisible?.() ?? true)) {
      this.markStale();
      return;
    }

    this.previewRenderStale = false;
    this.loadPreviewStyles();
    const markdownText = this.getContent();
    this.renderScheduler.cancel();
    this.mermaidHydrator.markPending();
    this.plantUmlHydrator.markPending();
    const initialRender = this.previewElement?.dataset.renderPhase === 'shell'
      && this.pendingRenderVersion === this.activeRenderVersion;
    this.pendingRenderVersion += 1;
    const scheduledVersion = this.pendingRenderVersion;
    const onRenderRequested = (queuedText, renderVersion) => {
      if (renderVersion === this.pendingRenderVersion) return this.render(queuedText, renderVersion);
    };
    if (immediate) return onRenderRequested(markdownText, scheduledVersion);
    this.renderScheduler.queue({ initialRender, markdownText, onRenderRequested, renderVersion: scheduledVersion });
  }


  async render(markdownText = this.getContent(), renderVersion = this.pendingRenderVersion) {
    if (!this.previewElement) {
      return;
    }

    try {
      const [result] = await Promise.all([
        this.renderExecutor.compile(markdownText, renderVersion, {
          frontmatterCollapsed: this.frontmatterCollapsed,
          frontmatterInteractive: true,
          subpath: this.getSubpath?.() ?? '',
        }),
        this._deferredPreviewStylesPromise,
      ]);
      if (renderVersion !== this.pendingRenderVersion) {
        return;
      }

      this.renderedMarkdown = markdownText;
      this.commitBaseRender(result, renderVersion);
    } catch (error) {
      if (renderVersion !== this.pendingRenderVersion) {
        return;
      }

      console.warn('[preview] Failed to render preview:', error);
    }
  }

  destroy() {
    this.pendingRenderVersion += 1;
    this.renderScheduler.destroy();
    this.diagramChrome.destroy();
    this.mermaidHydrator.destroy();
    this.plantUmlHydrator.destroy();
    this.renderExecutor.destroy();
    this.previewElement?.removeEventListener('click', this.handlePreviewClick);
    window.removeEventListener('resize', this.handleWindowResize);
  }

  setPhase(phase) {
    if (this.previewElement) {
      this.previewElement.dataset.renderPhase = phase;
    }
  }

  scheduleActiveMermaidRefit() {
    this.diagramChrome.scheduleActiveRefit({
      kind: 'mermaid',
      root: this.previewElement,
    });
  }

  scheduleActivePlantUmlRefit() {
    this.diagramChrome.scheduleActiveRefit({
      kind: 'plantuml',
      root: this.previewElement,
    });
  }

  setHydrationPaused(paused) {
    this.hydrationPaused = Boolean(paused);

    if (this.hydrationPaused) {
      this.mermaidHydrator.cancelPendingIdleWork();
      this.plantUmlHydrator.cancelPendingIdleWork();
      return;
    }

    this.mermaidHydrator.hydrateVisibleShells();
    this.mermaidHydrator.scheduleHydration();
    this.plantUmlHydrator.hydrateVisibleShells();
    this.plantUmlHydrator.scheduleHydration();
    this.updateHydrationPhase();
  }


  commitBaseRender({ html, stats }, renderVersion) {
    const scrollTop = this.previewContainer?.scrollTop ?? 0;
    this.activeRenderVersion = renderVersion;
    this.readyRenderVersion = 0;
    this.currentStats = stats;
    this.isLargeDocument = isLargeDocumentStats(stats);

    this.mermaidHydrator.cancelHydration({ preserveActiveShell: true });
    this.plantUmlHydrator.cancelHydration({ preserveActiveShell: true });
    this.mermaidHydrator.preserveHydratedShellsForCommit();
    this.plantUmlHydrator.preserveHydratedShellsForCommit();

    this.onBeforeRenderCommit?.(this.previewElement);
    const renderHost = this.ensureRenderHost();
    this.normalizePreviewChildren(renderHost);
    const paragraphUpdated = renderHost && updateParagraph(renderHost, this.renderedHtml, html);
    this.renderedHtml = null;
    if (renderHost && !paragraphUpdated) {
      const previousDisclosures = Array.from(renderHost.querySelectorAll('details[data-source-line]'));
      const folded = new Set(Array.from(renderHost.querySelectorAll('[data-preview-heading-collapsed="true"][id]'), (heading) => heading.id));
      renderHost.innerHTML = html;
      if (folded.size) {
        for (const heading of renderHost.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
          if (folded.has(heading.id)) heading.dataset.previewHeadingCollapsed = 'true';
        }
      }
      renderHost.querySelectorAll('details[data-source-line]').forEach((details, index) => {
        const defaultOpen = details.open;
        this.disclosureDefaults.set(details, defaultOpen);
        const previous = previousDisclosures[index];
        if (previous && this.disclosureDefaults.get(previous) === defaultOpen) {
          details.open = previous.open;
        }
      });
    }
    // Hydrated blocks and tables have their own DOM lifecycles and teardown.
    if (renderHost && (paragraphUpdated || !/<(?:div|pre|table|details|img|iframe|blockquote)\b|diagram-preview-shell/u.test(html))) {
      this.renderedHtml = html;
    }
    this.applyFrontmatterState();
    this.mermaidHydrator.reconcileHydratedShells();
    this.plantUmlHydrator.reconcileHydratedShells();
    // Detaching diagrams can clamp scrolling. Writing zero would force layout
    // before the editor and heading controls have been mounted.
    if (scrollTop) this.previewContainer.scrollTop = scrollTop;
    this.setPhase('base');

    this.outlineController?.refresh();
    this.onAfterRenderCommit?.(this.previewElement, {
      ...stats,
      isLargeDocument: this.isLargeDocument,
      paragraphUpdated,
      renderVersion,
    });

    const mermaidShellCount = this.mermaidHydrator.setupHydration(renderVersion);
    const plantUmlShellCount = this.plantUmlHydrator.setupHydration(renderVersion);

    if (mermaidShellCount === 0 && plantUmlShellCount === 0) {
      this.notifyReady();
    }
  }

  applyFrontmatterState() {
    const block = this.renderHost?.querySelector?.('.frontmatter-block');
    if (!(block instanceof HTMLElement)) {
      return;
    }

    const collapsed = this.frontmatterCollapsed;
    const toggle = block.querySelector('.frontmatter-toggle');
    const summary = block.querySelector('.frontmatter-summary');
    const content = block.querySelector('.frontmatter-content');

    block.dataset.collapsed = collapsed ? 'true' : 'false';
    if (toggle instanceof HTMLButtonElement) {
      toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      toggle.textContent = collapsed ? 'Show' : 'Hide';
    }
    if (summary instanceof HTMLElement) {
      summary.hidden = !collapsed;
    }
    if (content instanceof HTMLElement) {
      content.hidden = collapsed;
    }
  }

  handleFrontmatterLayoutChange() {
    this.outlineController?.refresh();
    this.onPreviewLayoutChange?.({
      isLargeDocument: this.isLargeDocument,
      renderVersion: this.activeRenderVersion,
      stats: this.currentStats,
    });
  }

  updateHydrationPhase() {
    if (this.hydrationPaused) {
      if (this.mermaidHydrator.hasPendingWork() || this.plantUmlHydrator.hasPendingWork()) {
        this.setPhase('base');
        return;
      }
    }

    if (this.mermaidHydrator.hasPendingWork() || this.plantUmlHydrator.hasPendingWork()) {
      this.setPhase('hydrating');
      return;
    }

    this.notifyReady();
  }

  notifyReady() {
    if (this.renderHost) {
      this.renderHost.style.minHeight = '';
    }

    this.setPhase('ready');

    if (this.readyRenderVersion === this.activeRenderVersion) {
      return;
    }

    this.readyRenderVersion = this.activeRenderVersion;
    this.onRenderComplete?.({
      isLargeDocument: this.isLargeDocument,
      stats: this.currentStats,
    });
  }
}

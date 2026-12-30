import { stripVaultFileExtension } from '../../domain/file-kind.js';
import { escapeHtml } from '../domain/vault-utils.js';

/**
 * BacklinksPanel — renders "Linked Mentions" for the current file.
 *
 * Desktop uses a docked bottom-left panel outside the preview scroll flow.
 * Mobile keeps an inline collapsible panel at the end of the preview content.
 */
export class BacklinksPanel {
  constructor({
    documentRef = document,
    headerPanelElement = null,
    inlinePanelElement = null,
    loadBacklinks = null,
    mobileBreakpointQuery = documentRef?.defaultView?.matchMedia?.('(max-width: 768px)'),
    onBeforeToggle = null,
    onFileSelect,
    panelElement,
  }) {
    this.documentRef = documentRef;
    this.headerPanel = headerPanelElement;
    this.panelRoot = panelElement;
    this.inlinePanel = inlinePanelElement;
    this.loadBacklinks = loadBacklinks;
    this.mobileBreakpointQuery = mobileBreakpointQuery;
    this.onBeforeToggle = onBeforeToggle;
    this.onFileSelect = onFileSelect;

    this._expanded = false;
    this._currentFile = null;
    this._displayMode = 'dock';
    this._fetchController = null;
    this._backlinks = [];
    this._pendingOutsidePointer = null;

    const desktopPanel = this.panelRoot?.querySelector('[data-backlinks-variant="dock"]') ?? this.panelRoot;
    this.panels = [
      this._createPanelRef(desktopPanel, this.panelRoot),
      this._createPanelRef(this.headerPanel, this.headerPanel),
      this._createPanelRef(this.inlinePanel, this.inlinePanel),
    ].filter(Boolean);

    this.handleDocumentPointerDown = (event) => {
      if (!this._expanded) {
        return;
      }

      const target = event?.target;
      if (target && this.panels.some(({ panel }) => panel?.contains?.(target))) {
        this._pendingOutsidePointer = null;
        return;
      }

      if (event?.pointerType === 'mouse' && event?.button !== 0) {
        return;
      }

      this._pendingOutsidePointer = {
        pointerId: event?.pointerId ?? 'mouse',
        startX: Number(event?.clientX ?? 0),
        startY: Number(event?.clientY ?? 0),
      };
    };

    this.handleDocumentPointerMove = (event) => {
      if (!this._pendingOutsidePointer) {
        return;
      }

      const deltaX = Math.abs(Number(event?.clientX ?? 0) - this._pendingOutsidePointer.startX);
      const deltaY = Math.abs(Number(event?.clientY ?? 0) - this._pendingOutsidePointer.startY);
      if (deltaX > 10 || deltaY > 10) {
        this._pendingOutsidePointer = null;
      }
    };

    this.handleDocumentPointerEnd = (event) => {
      if (!this._expanded || !this._pendingOutsidePointer) {
        return;
      }

      const target = event?.target;
      if (target && this.panels.some(({ panel }) => panel?.contains?.(target))) {
        this._pendingOutsidePointer = null;
        return;
      }

      this._pendingOutsidePointer = null;
      this.close();
    };

    this.handleDocumentKeyDown = (event) => {
      if (!this._expanded || event?.key !== 'Escape') {
        return;
      }

      event.preventDefault?.();
      this.close();
    };

    this.bindEvents();
  }

  bindEvents() {
    this.mobileBreakpointQuery?.addEventListener('change', () => this._applyExpandState());
    this.panels.forEach((refs) => {
      refs.header?.addEventListener('click', () => {
        if (this._backlinks.length === 0) return;
        this.onBeforeToggle?.();
        this._expanded = !this._expanded;
        this._pendingOutsidePointer = null;
        this._applyExpandState();
      });
    });

    this.documentRef?.addEventListener?.('pointerdown', this.handleDocumentPointerDown);
    this.documentRef?.addEventListener?.('pointermove', this.handleDocumentPointerMove, { passive: true });
    this.documentRef?.addEventListener?.('pointerup', this.handleDocumentPointerEnd);
    this.documentRef?.addEventListener?.('pointercancel', this.handleDocumentPointerEnd);
    this.documentRef?.addEventListener?.('keydown', this.handleDocumentKeyDown);
  }

  relatedFiles(filePath) {
    if (!filePath || this._currentFile !== filePath) return [];
    return [...this._outgoing, ...this._backlinks.map(({ file }) => file)];
  }

  async load(filePath) {
    if (!filePath || filePath !== this._currentFile) {
      this._currentFile = filePath;
      this._outgoing = [];
      this._backlinks = [];
      this._render();
      if (!filePath) return;
    }

    this._fetchController?.abort();
    this._fetchController = new AbortController();

    try {
      const backlinks = await this.loadBacklinks(filePath, {
        signal: this._fetchController.signal,
        onOutgoing: (files) => {
          if (this._currentFile === filePath) this._outgoing = files;
        },
      });
      if (this._currentFile !== filePath) return;
      this._backlinks = backlinks;
    } catch (error) {
      if (error.name === 'AbortError') return;
      console.warn('[backlinks] Failed to load:', error.message);
      this._backlinks = [];
    }

    this._render();
  }

  setDisplayMode(mode = 'dock') {
    const normalizedMode = mode === 'header' ? 'header' : 'dock';
    if (this._displayMode === normalizedMode) {
      return;
    }

    this._displayMode = normalizedMode;
    this._expanded = false;
    this._pendingOutsidePointer = null;
    this._render();
  }

  clear() {
    this._currentFile = null;
    this._backlinks = [];
    this._expanded = false;
    this._render();
  }

  close() {
    if (!this._expanded) {
      return;
    }

    this._expanded = false;
    this._pendingOutsidePointer = null;
    this._applyExpandState();
  }

  _createPanelRef(panel, root = panel) {
    if (!panel) {
      return null;
    }

    return {
      panel,
      header: panel.querySelector('.backlinks-header'),
      toggle: panel.querySelector('.backlinks-toggle'),
      countBadge: panel.querySelector('.backlinks-count'),
      body: panel.querySelector('.backlinks-body'),
      list: panel.querySelector('.backlinks-list'),
      root,
    };
  }

  _render() {
    const count = this._backlinks.length;
    const label = count === 1 ? 'Linked Mention' : 'Linked Mentions';
    const shouldShow = Boolean(this._currentFile) && count > 0;

    if (!shouldShow) {
      this._expanded = false;
    }

    this.panels.forEach((refs) => {
      const shouldShowPanel = shouldShow && this._shouldShowPanel(refs);

      refs.root?.classList?.toggle?.('hidden', !shouldShowPanel);
      refs.countBadge.textContent = shouldShow ? String(count) : '';
      refs.toggle.textContent = label;
      refs.header?.classList.toggle('backlinks-header-empty', !shouldShowPanel);

      refs.list.innerHTML = '';
    });

    this._applyExpandState();
  }

  _shouldShowPanel(refs) {
    const variant = refs.panel?.getAttribute?.('data-backlinks-variant') ?? '';
    return (
      variant === 'header'
        ? this._displayMode === 'header'
        : (variant === 'dock' ? this._displayMode === 'dock' : true)
    );
  }

  _renderList(listElement) {
    const fragment = this.documentRef?.createDocumentFragment?.();
    const target = fragment ?? listElement;

    this._backlinks.forEach((backlink) => {
      target.appendChild(this._createBacklinkItem(backlink));
    });

    if (fragment) {
      listElement.appendChild(fragment);
    }
  }

  _createBacklinkItem(backlink) {
    const fileName = stripVaultFileExtension(backlink.file.split('/').pop());
    const dirPath = backlink.file.includes('/')
      ? backlink.file.substring(0, backlink.file.lastIndexOf('/'))
      : '';

    const item = this.documentRef.createElement('button');
    item.type = 'button';
    item.className = 'backlink-item';
    item.addEventListener('click', () => {
      this.close();
      this.onFileSelect?.(backlink.file);
    });

    const nameRow = this.documentRef.createElement('div');
    nameRow.className = 'backlink-file-name';
    nameRow.innerHTML = `
      <span>${escapeHtml(fileName)}</span>
      ${dirPath ? `<span class="backlink-dir">${escapeHtml(dirPath)}</span>` : ''}
    `;
    item.appendChild(nameRow);

    backlink.contexts.slice(0, 3).forEach((ctx) => {
      const contextElement = this.documentRef.createElement('div');
      contextElement.className = 'backlink-context';
      contextElement.textContent = ctx;
      item.appendChild(contextElement);
    });

    if (backlink.contexts.length > 3) {
      const moreElement = this.documentRef.createElement('div');
      moreElement.className = 'backlink-context backlink-more';
      moreElement.textContent = `+${backlink.contexts.length - 3} more`;
      item.appendChild(moreElement);
    }

    return item;
  }

  _applyExpandState() {
    this.panels.forEach((refs) => {
      const expanded = this._expanded && this._backlinks.length > 0 && this._shouldShowPanel(refs);
      // A breakpoint change can reveal a different list while the panel stays open.
      const visible = !this.mobileBreakpointQuery
        || this.mobileBreakpointQuery.matches === (refs.panel === this.inlinePanel);
      if (expanded && visible && !refs.list.children.length) this._renderList(refs.list);
      refs.panel.classList.toggle('expanded', expanded);
      refs.header?.setAttribute('aria-expanded', String(expanded));
      refs.header?.setAttribute('aria-disabled', String(this._backlinks.length === 0));
      refs.body?.setAttribute('aria-hidden', String(!expanded));
      refs.body?.toggleAttribute('inert', !expanded);
    });
  }
}

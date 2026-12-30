import { INLINE_ACTIONS } from '../../domain/markdown-toolbar-actions.js';
import {
  clamp,
  createCommentMarkerContent,
  createRectFromRects,
  findUniqueQuoteRange,
  isLeafSourceBlock,
  normalizeGroupKeys,
  overlapsAnchorRange,
  pointIntersectsRect,
  readSourceRange,
  serializeGroupKeys,
  toRelativeRect,
} from './comment-ui-shared.js';

function setInteractionClasses(element, isActive, isHovered) {
  element.classList.toggle('is-active', isActive);
  element.classList.toggle('is-hovered', isHovered);
  element.classList.toggle('is-passive', !isActive && !isHovered);
}

/** Presence color of the user who created the first thread in a group. */
function groupAuthorColor(group) {
  for (const thread of group?.threads ?? []) {
    const color = thread?.createdByColor || thread?.messages?.[0]?.userColor;
    if (color) {
      return color;
    }
  }
  return '';
}

/** @this {any} */
function refreshLayout() {
  const groups = this.getThreadGroups();
  this.renderEditorLayer(groups);
  this.renderPreviewLayer(groups);
  this.syncEditorTextHighlights(groups);
  this.repositionActiveCard();
}

/** @this {any} */
function syncEditorTextHighlights(groups = this.getThreadGroups()) {
  if (typeof this.session?.setCommentHighlights !== 'function') {
    return;
  }

  const entries = groups.map((group) => ({
    anchor: group.anchor,
    color: groupAuthorColor(group),
  }));
  const signature = JSON.stringify(entries.map(({ anchor, color }) => [
    anchor?.anchorKind || anchor?.kind || 'line',
    anchor?.startIndex ?? null,
    anchor?.endIndex ?? null,
    anchor?.startLine ?? null,
    anchor?.endLine ?? null,
    color,
  ]));
  if (signature === this.commentHighlightSignature && this.session === this.commentHighlightSession) {
    return;
  }

  this.commentHighlightSignature = signature;
  this.commentHighlightSession = this.session;
  this.session.setCommentHighlights(entries);
}

/** @this {any} */
/** @this {any} */
function scheduleLayoutRefresh() {
  if (this.layoutFrame) {
    return;
  }

  this.layoutFrame = requestAnimationFrame(() => {
    this.layoutFrame = 0;
    this.refreshLayout();
  });
}

/** @this {any} */
function ensureEditorLayer() {
  if (this.editorLayer?.isConnected && this.editorLayer.parentElement === this.editorContainer) {
    return this.editorLayer;
  }

  const layer = document.createElement('div');
  layer.className = 'comment-editor-layer';
  this.editorContainer?.appendChild(layer);
  this.editorLayer = layer;
  return layer;
}

/** @this {any} */
function renderEditorLayer(groups = this.getThreadGroups()) {
  const layer = this.ensureEditorLayer();

  const containerRect = this.supported && this.session
    && (groups.length || this.committedSelectionAnchor)
    && this.editorContainer?.getBoundingClientRect?.();
  if (!containerRect) {
    syncSelectionActions(this, layer, 'editor');
    if (layer.childElementCount > 0) {
      layer.replaceChildren();
    }
    return;
  }

  const existingBadges = new Map(
    Array.from(layer.querySelectorAll('.comment-editor-badge'))
      .map((button) => [button.dataset.commentEditorGroupKey, button]),
  );
  const visibleGroupKeys = new Set();
  groups.forEach((group) => {
    const rect = this.session.getCommentAnchorClientRect?.(group.anchor);
    if (!rect) {
      return;
    }

    const relativeRect = toRelativeRect(rect, containerRect);
    if (relativeRect.bottom < 0 || relativeRect.top > containerRect.height) {
      return;
    }

    let button = existingBadges.get(group.key);
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'ui-state-marker ui-state-marker--comment comment-editor-badge';
      button.dataset.commentEditorGroupKey = group.key;
      button.addEventListener('pointerdown', (event) => {
        event.preventDefault();
      });
      button.addEventListener('pointerenter', () => {
        this.updateHoveredEditorGroups([button.dataset.commentEditorGroupKey]);
      });
      button.addEventListener('pointerleave', () => {
        this.updateHoveredEditorGroups([]);
      });
      button.addEventListener('focusin', () => {
        this.updateHoveredEditorGroups([button.dataset.commentEditorGroupKey]);
      });
      button.addEventListener('focusout', () => {
        this.updateHoveredEditorGroups([]);
      });
      button.addEventListener('click', () => {
        const currentGroup = button.commentGroup;
        if (!currentGroup) {
          return;
        }
        this.openThreadGroup(currentGroup, {
          anchor: currentGroup.anchor,
          origin: 'editor',
          sourceRect: button.commentSourceRect,
        });
      });
      layer.appendChild(button);
    }

    button.commentGroup = group;
    button.commentSourceRect = rect;
    if (button.dataset.count !== String(group.threads.length)) {
      button.dataset.count = String(group.threads.length);
      button.replaceChildren(createCommentMarkerContent(group.threads.length));
    }
    const isActive = this.activeCard?.groupKey === group.key;
    const isHovered = this.hoveredEditorGroupKeys.includes(group.key);
    setInteractionClasses(button, isActive, isHovered);
    const authorColor = groupAuthorColor(group);
    if (authorColor) {
      button.style.setProperty('--comment-highlight-color', authorColor);
    }
    button.setAttribute('aria-label', `${group.threads.length} comment thread${group.threads.length === 1 ? '' : 's'}`);
    const top = Math.max(relativeRect.top, 8);
    button.style.top = `${top}px`;
    button.style.left = `${Math.max(containerRect.width - 36, 8)}px`;
    button.title = `${group.threads.length} comment${group.threads.length === 1 ? '' : 's'}`;
    visibleGroupKeys.add(group.key);
  });

  existingBadges.forEach((button, groupKey) => {
    if (!visibleGroupKeys.has(groupKey)) {
      button.remove();
    }
  });

  const anchor = !this.previewSelection && !this.session.isEditingPreview?.() && this.committedSelectionAnchor;
  syncSelectionActions(this, layer, 'editor', anchor, containerRect);
}

function bindSelectionTouch(ui, root) {
  // Keep focus in the editor. Safari can dismiss its native selection before
  // the compatibility click, or omit that click entirely.
  root.addEventListener('touchstart', (event) => {
    const button = event.target.closest('button');
    if (!button || event.touches.length !== 1) {
      ui.pressedSelectionButton = null;
      return;
    }
    event.preventDefault();
    ui.pressedSelectionButton = button;
  }, { passive: false });

  const finish = (event) => {
    const button = ui.pressedSelectionButton;
    ui.pressedSelectionButton = null;
    if (!button || !root.contains(button)) return;
    const touch = event.type === 'touchend' && event.changedTouches[0];
    if (touch && !event.touches.length && button.isConnected
      && button.contains(document.elementFromPoint(touch.clientX, touch.clientY))) {
      const range = ui.previewSelection?.range;
      const selection = window.getSelection();
      if (selection?.isCollapsed && range && !range.collapsed && ui.previewElement.contains(range.commonAncestorContainer)) {
        selection.removeAllRanges();
        selection.addRange(range);
      }
      button.click();
    }
    ui.handleDocumentSelectionChange();
  };
  root.addEventListener('touchend', finish);
  root.addEventListener('touchcancel', finish);
}

function createSelectionActions(ui, origin, formatting) {
  const preview = origin === 'preview';
  const comment = document.createElement('button');
  comment.type = 'button';
  comment.className = 'ui-chip-button ui-chip-button--comment '
    + (preview ? 'comment-preview-selection-chip' : 'comment-selection-chip');
  comment.textContent = 'Comment';
  comment.setAttribute('aria-label', preview ? 'Comment on selected preview text' : 'Comment on selected text');
  comment.addEventListener('click', (event) => {
    event.stopPropagation();
    ui.openComposerForSelection(origin, comment.getBoundingClientRect(), preview ? ui.previewSelection : null);
  });

  const root = formatting ? document.createElement('div') : comment;
  root.classList.add('selection-actions');
  bindSelectionTouch(ui, root);
  root.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  if (formatting) {
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', 'Selection formatting');
    for (const { action, label, icon } of INLINE_ACTIONS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ui-icon-button ui-icon-button--toolbar';
      button.title = label;
      button.setAttribute('aria-label', label + ' selection');
      button.dataset.selectionFormat = action;
      button.innerHTML = icon;
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        ui.onFormatSelection(origin, action);
        ui.scheduleLayoutRefresh();
      });
      root.append(button);
    }
    root.append(comment);
  }
  return root;
}

function selectionRect(ui, origin, selection) {
  if (origin === 'editor') {
    return ui.session.getCommentAnchorClientRect?.(selection) ?? ui.session.getSelectionChipClientRect?.(selection);
  }
  return createRectFromRects(Array.from(selection.range?.getClientRects?.() ?? [])) || selection.rect;
}

function selectionFormatting(ui, origin, selection) {
  if (ui.fileKind !== 'markdown' || !ui.onFormatSelection) return null;
  if (origin === 'preview' && !ui.session?.isEditingPreview?.()) {
    const editable = (node) => (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)
      ?.closest('.preview-editable:not(pre)');
    const { startContainer, endContainer } = selection.range;
    return editable(startContainer) && editable(endContainer) ? [] : null;
  }
  return ui.session?.getSelectionFormatting?.(origin);
}

function syncSelectionActions(ui, layer, origin, selection, bounds) {
  let root = ui.selectionActions[origin];
  // Leave the text and its selection handles to the native Copy/Paste menu.
  const header = selection && ui.dockSelectionActions.matches
    && layer.closest('.editor-pane, .preview-pane')?.querySelector(':scope > .pane-header');
  const rect = selection && !header && selectionRect(ui, origin, selection);
  const viewport = (rect && origin === 'preview' && ui.previewContainer?.getBoundingClientRect()) || bounds;
  if (ui.activeCard?.mode === 'create' || (!header && (!rect || rect.bottom < viewport.top || rect.top > viewport.bottom))) {
    root?.remove();
    ui.selectionActions[origin] = null;
    return;
  }

  const marks = selectionFormatting(ui, origin, selection);
  if (!root || Boolean(marks) !== root.hasAttribute('role')) {
    root?.remove();
    root = createSelectionActions(ui, origin, Boolean(marks));
    ui.selectionActions[origin] = root;
  }
  const parent = header || layer;
  if (root.parentNode !== parent) {
    root.style.removeProperty('top');
    root.style.removeProperty('left');
    parent.append(root);
  }
  for (const button of root.querySelectorAll('[data-selection-format]')) {
    button.setAttribute('aria-pressed', String(marks.includes(button.dataset.selectionFormat)));
  }

  if (header) return;
  const gap = 8;
  const height = root.offsetHeight;
  const width = root.offsetWidth;
  const minTop = Math.max(viewport.top, bounds.top) + gap;
  const maxTop = Math.max(minTop, Math.min(viewport.bottom, bounds.bottom) - height - gap);
  const above = rect.top - height - gap;
  // At the top of the pane, keep the next line clickable when there's room alongside the selection.
  let top = above < minTop ? rect.bottom + gap : above;
  let left = rect.left;
  if (above < minTop && rect.right + width + 2 * gap <= bounds.right) {
    top = rect.top;
    left = rect.right + gap;
  }
  root.style.top = (clamp(top, minTop, maxTop) - bounds.top) + 'px';
  root.style.left = clamp(left - bounds.left, gap, Math.max(gap, bounds.width - width - gap)) + 'px';
}

/** @this {any} */
function ensurePreviewLayer() {
  if (this.previewLayer?.isConnected && this.previewLayer.parentElement === this.previewElement) {
    return this.previewLayer;
  }

  const highlightLayer = document.createElement('div');
  highlightLayer.className = 'comment-preview-highlights';
  const markerLayer = document.createElement('div');
  markerLayer.className = 'comment-preview-layer';
  this.previewElement?.append(highlightLayer, markerLayer);
  this.previewHighlightLayer = highlightLayer;
  this.previewLayer = markerLayer;
  return markerLayer;
}

function previewDiagramRanges(previewElement) {
  return Array.from(previewElement.querySelectorAll('.mermaid-shell, .plantuml-shell'), readSourceRange);
}

function previewBlockRanges(previewElement) {
  return Array.from(previewElement.querySelectorAll('[data-source-line]'))
    .filter(isLeafSourceBlock)
    .map(readSourceRange);
}

/** @this {any} */
function renderPreviewLayer(groups = this.getThreadGroups()) {
  this.ensurePreviewLayer();

  const creatingPreviewComment = this.activeCard?.mode === 'create' && this.activeCard.origin === 'preview';
  if (!this.supported || !this.previewElement || (!groups.length && !this.previewSelection && !creatingPreviewComment)) {
    syncSelectionActions(this, this.previewLayer, 'preview');
    if (this.previewLayer?.childElementCount > 0) {
      this.previewLayer.replaceChildren();
    }
    if (this.previewHighlightLayer?.childElementCount > 0) {
      this.previewHighlightLayer.replaceChildren();
    }
    this.previewHoverRegions = [];
    this.updateHoveredPreviewGroups([]);
    return;
  }

  const previewRect = this.previewElement.getBoundingClientRect();
  // Read line attributes once per layout so every group sees the current preview.
  const targetContext = groups.length ? {
    diagramShells: previewDiagramRanges(this.previewElement),
    sourceBlocks: previewBlockRanges(this.previewElement),
  } : undefined;
  const existingHighlights = new Map(
    Array.from(this.previewHighlightLayer?.querySelectorAll('[data-comment-preview-highlight-key]') ?? [])
      .map((highlight) => [highlight.dataset.commentPreviewHighlightKey, highlight]),
  );
  const visibleHighlightKeys = new Set();
  const renderHighlight = ({ color = '', groupKey = '', isActive, isHovered, key, rect }) => {
    let highlight = existingHighlights.get(key);
    if (!highlight) {
      highlight = document.createElement('div');
      highlight.className = 'comment-preview-highlight';
      highlight.dataset.commentPreviewHighlightKey = key;
      this.previewHighlightLayer?.appendChild(highlight);
    }
    if (color) {
      highlight.style.setProperty('--comment-highlight-color', color);
    }
    if (groupKey) {
      highlight.dataset.commentPreviewGroupKey = groupKey;
      highlight.dataset.commentPreviewGroupKeys = groupKey;
    } else {
      delete highlight.dataset.commentPreviewGroupKey;
      delete highlight.dataset.commentPreviewGroupKeys;
    }
    setInteractionClasses(highlight, isActive, isHovered);
    highlight.style.left = `${rect.left - previewRect.left}px`;
    highlight.style.top = `${rect.top - previewRect.top}px`;
    highlight.style.width = `${rect.width}px`;
    highlight.style.height = `${rect.height}px`;
    visibleHighlightKeys.add(key);
  };

  if (creatingPreviewComment) {
    const selectionRects = Array.from(this.activeCard.previewRange?.getClientRects?.() ?? []);
    const highlightRects = selectionRects.length > 0
      ? selectionRects
      : [this.resolvePreviewTarget(this.activeCard.anchor, targetContext)?.bubbleRect].filter(Boolean);
    highlightRects.forEach((rect, index) => {
      renderHighlight({
        isActive: true,
        isHovered: false,
        key: `selection:${index}`,
        rect,
      });
    });
  }

  const hoverRegions = [];
  groups.forEach((group) => {
    const target = this.resolvePreviewTarget(group.anchor, targetContext);
    if (!target?.bubbleRect) {
      return;
    }

    hoverRegions.push({
      key: group.key,
      rects: target.hoverRects?.length > 0 ? target.hoverRects : [target.bubbleRect],
    });

    const isActive = this.activeCard?.groupKey === group.key;
    const isHovered = this.hoveredPreviewGroupKeys.includes(group.key);

    const authorColor = groupAuthorColor(group);
    const highlightRects = target.highlightRects?.length > 0
      ? target.highlightRects
      : (document.documentElement.dataset.commentHighlight === 'author'
        ? target.hoverRects ?? []
        : []);
    highlightRects.forEach((rect, index) => {
      renderHighlight({
        color: authorColor,
        groupKey: group.key,
        isActive,
        isHovered,
        key: `${group.key}:highlight:${index}`,
        rect,
      });
    });
  });

  syncSelectionActions(this, this.previewLayer, 'preview', this.previewSelection, previewRect);

  existingHighlights.forEach((highlight, key) => {
    if (!visibleHighlightKeys.has(key)) {
      highlight.remove();
    }
  });
  this.previewHoverRegions = hoverRegions;
  if (this.lastPreviewPointerPosition) {
    this.updateHoveredPreviewGroups(
      this.getPreviewGroupKeysAtPoint(this.lastPreviewPointerPosition.x, this.lastPreviewPointerPosition.y),
    );
  }
}

function clearPreviewSelection() {
  this.previewSelection = null;
  window.getSelection()?.removeAllRanges();
  this.scheduleLayoutRefresh();
}

/** @this {any} */
function resolvePreviewTarget(anchor, { diagramShells = null, sourceBlocks = null } = {}) {
  if (!this.previewElement || !anchor) {
    return null;
  }

  const diagramShell = (diagramShells ?? previewDiagramRanges(this.previewElement))
    .find((range) => overlapsAnchorRange(range, anchor))?.element;
  if (diagramShell) {
    const rect = diagramShell.getBoundingClientRect();
    return {
      bubbleRect: rect,
      highlightRects: [],
      hoverRects: [rect],
    };
  }

  const candidates = [];
  for (const range of sourceBlocks ?? previewBlockRanges(this.previewElement)) {
    if (overlapsAnchorRange(range, anchor)) candidates.push(range.element);
  }

  if (anchor.kind === 'text' && anchor.quote) {
    const matches = candidates
      .map((element) => ({ element, range: findUniqueQuoteRange(element, anchor.quote) }))
      .filter((candidate) => candidate.range);
    if (matches.length === 1) {
      const rects = Array.from(matches[0].range.getClientRects());
      const bubbleRect = createRectFromRects(rects) || matches[0].element.getBoundingClientRect();
      return {
        bubbleRect,
        highlightRects: rects,
        hoverRects: rects,
      };
    }
  }

  const fallback = candidates[0];
  if (!fallback) {
    return null;
  }

  const rect = fallback.getBoundingClientRect();
  return {
    bubbleRect: rect,
    highlightRects: [],
    hoverRects: [rect],
  };
}

/** @this {any} */
function getPreviewGroupKeysForTarget(target) {
  if (!(target instanceof Node)) {
    return [];
  }

  const keyCarrier = target.closest?.('[data-comment-preview-group-keys]');
  if (keyCarrier?.dataset?.commentPreviewGroupKey) {
    return [keyCarrier.dataset.commentPreviewGroupKey];
  }
  return serializeGroupKeys(
    String(keyCarrier?.dataset?.commentPreviewGroupKeys ?? '')
      .split(/\s+/)
      .filter(Boolean),
  ).split(' ').filter(Boolean);
}

/** @this {any} */
function getPreviewGroupKeysAtPoint(x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return [];
  }

  const targetAtPoint = document.elementFromPoint(x, y);
  const targetKeys = this.getPreviewGroupKeysForTarget(targetAtPoint);
  if (targetKeys.length > 0) {
    return targetKeys;
  }

  const matchingKeys = this.previewHoverRegions
    .filter((region) => region.rects.some((rect) => pointIntersectsRect(x, y, rect)))
    .map((region) => region.key);
  return normalizeGroupKeys(matchingKeys);
}

/** @this {any} */
function updateHoveredPreviewGroups(nextKeys = []) {
  const normalizedKeys = normalizeGroupKeys(nextKeys);
  const signature = normalizedKeys.join(' ');
  if (signature === this.hoveredPreviewGroupKeysSignature) {
    return;
  }

  this.hoveredPreviewGroupKeys = normalizedKeys;
  this.hoveredPreviewGroupKeysSignature = signature;
  this.syncHoveredCommentClasses();
}

/** @this {any} */
function updateHoveredEditorGroups(nextKeys = []) {
  const normalizedKeys = normalizeGroupKeys(nextKeys);
  const signature = normalizedKeys.join(' ');
  if (signature === this.hoveredEditorGroupKeysSignature) {
    return;
  }

  this.hoveredEditorGroupKeys = normalizedKeys;
  this.hoveredEditorGroupKeysSignature = signature;
  this.syncHoveredCommentClasses();
}

/** @this {any} */
function syncHoveredCommentClasses() {
  this.editorLayer?.querySelectorAll('.comment-editor-badge').forEach((button) => {
    const groupKey = button.dataset.commentEditorGroupKey;
    setInteractionClasses(
      button,
      this.activeCard?.groupKey === groupKey,
      this.hoveredEditorGroupKeys.includes(groupKey),
    );
  });

  const previewElements = [
    ...Array.from(this.previewLayer?.querySelectorAll('[data-comment-preview-group-key]') ?? []),
    ...Array.from(this.previewHighlightLayer?.querySelectorAll('[data-comment-preview-group-key]') ?? []),
  ];
  previewElements.forEach((element) => {
    const groupKey = element.dataset.commentPreviewGroupKey;
    setInteractionClasses(
      element,
      this.activeCard?.groupKey === groupKey,
      this.hoveredPreviewGroupKeys.includes(groupKey),
    );
  });
}

/** @this {any} */
function syncHoveredPreviewGroupsFromTarget(target) {
  this.updateHoveredPreviewGroups(this.getPreviewGroupKeysForTarget(target));
}

/** @this {any} */
export const commentUiLayoutMethods = {
  clearPreviewSelection,
  ensureEditorLayer,
  ensurePreviewLayer,
  getPreviewGroupKeysAtPoint,
  getPreviewGroupKeysForTarget,
  refreshLayout,
  renderEditorLayer,
  renderPreviewLayer,
  resolvePreviewTarget,
  scheduleLayoutRefresh,
  syncEditorTextHighlights,
  syncHoveredCommentClasses,
  syncHoveredPreviewGroupsFromTarget,
  updateHoveredEditorGroups,
  updateHoveredPreviewGroups,
};

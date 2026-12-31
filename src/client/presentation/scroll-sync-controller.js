import { clamp } from '../domain/vault-utils.js';
import { cancelIdleRender, requestIdleRender } from '../browser-utils.js';

const VIEWPORT_FOCUS_RATIO = 0.35;
const LARGE_DOCUMENT_EDITOR_IDLE_MS = 120;
const MIN_VIEWPORT_FOCUS_OFFSET = 12;
const TOP_SCROLL_EPSILON = 2;
// SVG renderers may expose source lines relative to the diagram, not the document.
const SOURCE_BLOCK_SELECTOR = '[data-source-line]:not(svg, svg *, details:not([open]) > :not(summary:first-of-type), details:not([open]) > :not(summary:first-of-type) *)';
const SCROLL_INPUT_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'];

function getScrollableRange(element) {
  return Math.max(element.scrollHeight - element.clientHeight, 0);
}

function clampScrollTop(value) {
  return Math.max(value, 0);
}

function getViewportFocusOffset(element) {
  return Math.max(element.clientHeight * VIEWPORT_FOCUS_RATIO, MIN_VIEWPORT_FOCUS_OFFSET);
}

function isNearTopOfScrollRange(element) {
  return (element?.scrollTop ?? 0) <= TOP_SCROLL_EPSILON;
}

function upperBound(boundaries, value) {
  let lo = 0;
  let hi = boundaries.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (boundaries[mid] <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export class ScrollSyncController {
  constructor({
    getEditorLineNumber,
    onEditorScrollActivityChange,
    previewContainer,
    previewElement,
    scrollEditorToLine,
  }) {
    this.getEditorLineNumber = getEditorLineNumber;
    this.onEditorScrollActivityChange = onEditorScrollActivityChange;
    this.previewContainer = previewContainer;
    this.previewElement = previewElement;
    this.scrollEditorToLine = scrollEditorToLine;
    this.editorScroller = null;
    this.editorScrollActive = false;
    this.editorScrollIdleTimer = null;
    this.scrollUnlockFrames = new Map();
    this.pendingSync = null;
    this.frameId = null;
    this.previewBlocks = null;
    this.blockIndexes = new WeakMap();
    this.previewBlocksWarmId = null;
    this.previewBlocksReadyCallbacks = [];
    this.largeDocumentMode = false;
    this.lastInteractionSource = 'editor';
    this.previewHeadingId = null;
    this.scrollInputSource = null;
    this.suspendedUntil = 0;
    this.listenerController = null;
    this.editorListenerController = null;

    this.handleScrollInput = (event) => {
      const source = event.currentTarget;
      // Layout and hydration can emit scroll events long after a frame lock expires.
      // Only input in the other pane transfers control of scroll synchronization.
      this.scrollInputSource = source;
      this.previewHeadingId = null;
      // Toggling a task rerenders the same lines. Reversing the mapping here
      // would snap Source to a rounded line. A real scroll (including a swipe
      // starting on the checkbox) still takes over in handlePreviewScroll.
      const taskActivation = source === this.previewContainer
        && (event.type === 'pointerdown' || event.type === 'touchstart' || event.key === ' ')
        && event.target?.matches?.('.task-list-item input[type="checkbox"]');
      if (!taskActivation) this.lastInteractionSource = source === this.editorScroller ? 'editor' : 'preview';
      // A collaborator's input takes priority over pending programmatic scrolling.
      this.pendingSync = null;
      cancelAnimationFrame(this.scrollUnlockFrames.get(source));
      this.scrollUnlockFrames.delete(source);
      const target = source === this.editorScroller ? this.previewContainer : this.editorScroller;
      if (target) this.lockScrollTarget(target);
      if (source === this.previewContainer) {
        clearTimeout(this.editorScrollIdleTimer);
        this.editorScrollIdleTimer = null;
        this.setEditorScrollActive(false);
      }
    };

    this.handleEditorScroll = () => {
      if (!this.editorScroller || (this.scrollInputSource && this.scrollInputSource !== this.editorScroller)
        || this.scrollUnlockFrames.has(this.editorScroller) || this.isSuspended()) {
        return;
      }

      this.lastInteractionSource = 'editor';
      if (this.largeDocumentMode) {
        this.setEditorScrollActive(true);
        this.scheduleEditorScrollIdle();
        this.scheduleSync(this.editorScroller, this.previewContainer, {
          preferApproximateMapping: true,
        });
        return;
      }

      this.scheduleSync(this.editorScroller, this.previewContainer);
    };

    this.handlePreviewScroll = () => {
      if (!this.previewContainer || (this.scrollInputSource && this.scrollInputSource !== this.previewContainer)
        || this.scrollUnlockFrames.has(this.previewContainer) || this.isSuspended()) {
        return;
      }

      this.lastInteractionSource = 'preview';
      this.scheduleSync(this.previewContainer, this.editorScroller);
    };
  }

  initialize() {
    this.listenerController?.abort();
    this.listenerController = new AbortController();
    const { signal } = this.listenerController;
    this.previewContainer?.addEventListener('scroll', this.handlePreviewScroll, { passive: true, signal });
    this.previewElement?.addEventListener('toggle', (event) => {
      if (event.target instanceof HTMLDetailsElement) {
        this.invalidatePreviewBlocks();
      }
    }, { capture: true, signal });
    SCROLL_INPUT_EVENTS.forEach((type) => this.previewContainer?.addEventListener(type, this.handleScrollInput, { passive: true, signal }));
  }

  attachEditorScroller(editorScroller) {
    if (this.editorScroller === editorScroller) {
      return;
    }

    this.editorListenerController?.abort();
    this.editorScroller = editorScroller;
    this.previewHeadingId = null;
    this.scrollInputSource = null;
    if (!this.editorScroller) {
      this.editorListenerController = null;
      return;
    }

    this.editorListenerController = new AbortController();
    const { signal } = this.editorListenerController;
    this.editorScroller.addEventListener('scroll', this.handleEditorScroll, { passive: true, signal });
    SCROLL_INPUT_EVENTS.forEach((type) => this.editorScroller.addEventListener(type, this.handleScrollInput, { passive: true, signal }));
  }

  syncPreviewToEditor() {
    this.lastInteractionSource = 'editor';
    this.sync(this.editorScroller, this.previewContainer);
  }

  syncEditorToPreview() {
    this.lastInteractionSource = 'preview';
    this.sync(this.previewContainer, this.editorScroller);
  }

  destroy() {
    this.listenerController?.abort();
    this.listenerController = null;
    this.editorListenerController?.abort();
    this.editorListenerController = null;
    this.editorScroller = null;
    this.scrollInputSource = null;
    clearTimeout(this.editorScrollIdleTimer);
    this.editorScrollIdleTimer = null;
    this.pendingSync = null;
    this.previewBlocks = null;
    cancelIdleRender(this.previewBlocksWarmId);
    this.previewBlocksWarmId = null;
    this.previewBlocksReadyCallbacks = [];
    this.scrollUnlockFrames.forEach((frame) => cancelAnimationFrame(frame));
    this.scrollUnlockFrames.clear();
    this.editorScrollActive = false;
    this.lastInteractionSource = 'editor';
    this.suspendedUntil = 0;

    if (this.frameId) {
      cancelAnimationFrame(this.frameId);
      this.frameId = null;
    }
  }

  scheduleSync(source, target, { preferApproximateMapping = false } = {}) {
    if (!source || !target || this.scrollUnlockFrames.has(source) || this.isSuspended()) {
      return;
    }

    this.pendingSync = { preferApproximateMapping, source, target };
    if (this.frameId) {
      return;
    }

    this.frameId = requestAnimationFrame(() => {
      this.frameId = null;

      if (!this.pendingSync) {
        return;
      }

      const {
        preferApproximateMapping: pendingPreferApproximateMapping,
        source: pendingSource,
        target: pendingTarget,
      } = this.pendingSync;
      this.pendingSync = null;
      this.sync(pendingSource, pendingTarget, {
        preferApproximateMapping: pendingPreferApproximateMapping,
      });
    });
  }

  invalidatePreviewBlocks() {
    this.previewBlocks = null;
    cancelIdleRender(this.previewBlocksWarmId);
    this.previewBlocksWarmId = null;
    this.previewBlocksReadyCallbacks = [];
  }

  setLargeDocumentMode(enabled) {
    this.largeDocumentMode = Boolean(enabled);
    if (!this.largeDocumentMode) {
      clearTimeout(this.editorScrollIdleTimer);
      this.editorScrollIdleTimer = null;
      this.setEditorScrollActive(false);
    }
  }

  warmPreviewBlocks({ onReady } = {}) {
    if (typeof onReady === 'function') {
      if (this.previewBlocks) {
        onReady(this.previewBlocks);
      } else {
        this.previewBlocksReadyCallbacks.push(onReady);
      }
    }

    if (!this.largeDocumentMode) {
      // At the top, editor-to-preview sync already knows the target offset.
      // Let the first scroll that needs line mapping build it on demand.
      if (!this.previewBlocks && (this.lastInteractionSource !== 'editor' || !isNearTopOfScrollRange(this.editorScroller))) {
        this.previewBlocks = this.buildPreviewBlocks();
      }

      this.flushPreviewBlocksReadyCallbacks();
      return;
    }

    if (this.previewBlocks || this.previewBlocksWarmId !== null) {
      return;
    }

    this.previewBlocksWarmId = requestIdleRender(() => {
      this.previewBlocksWarmId = null;
      this.previewBlocks = this.buildPreviewBlocks();
      this.flushPreviewBlocksReadyCallbacks();
    }, 500);
  }

  realignAfterLayoutChange() {
    const runRealignment = () => {
      if (this.lastInteractionSource === 'preview') {
        this.syncEditorToPreview();
        return;
      }

      this.syncPreviewToEditor();
    };

    if (this.largeDocumentMode && !this.previewBlocks) {
      this.warmPreviewBlocks({
        onReady: () => runRealignment(),
      });
      return;
    }

    runRealignment();
  }

  notePreviewNavigation(durationMs = 250, headingId = null) {
    this.previewHeadingId = headingId;
    this.lastInteractionSource = 'preview';
    this.scrollInputSource = null;
    this.pendingSync = null;
    this.suspendSync(durationMs);
  }

  suspendSync(durationMs = 250) {
    this.suspendedUntil = performance.now() + durationMs;
  }

  isSuspended() {
    return performance.now() < this.suspendedUntil;
  }

  flushPreviewBlocksReadyCallbacks() {
    if (this.previewBlocksReadyCallbacks.length === 0) {
      return;
    }

    const callbacks = this.previewBlocksReadyCallbacks.splice(0);
    callbacks.forEach((callback) => {
      try {
        callback(this.previewBlocks ?? []);
      } catch (error) {
        console.warn('[scroll-sync] Preview block callback failed:', error);
      }
    });
  }

  setEditorScrollActive(active) {
    if (this.editorScrollActive === active) {
      return;
    }

    this.editorScrollActive = active;
    this.onEditorScrollActivityChange?.(active);
  }

  scheduleEditorScrollIdle() {
    clearTimeout(this.editorScrollIdleTimer);
    this.editorScrollIdleTimer = setTimeout(() => {
      this.editorScrollIdleTimer = null;
      this.setEditorScrollActive(false);
      this.syncPreviewToEditor();
    }, LARGE_DOCUMENT_EDITOR_IDLE_MS);
  }

  sync(source, target, { preferApproximateMapping = false } = {}) {
    if (!source?.clientHeight || !target?.clientHeight || this.scrollUnlockFrames.has(source) || this.isSuspended()) {
      return;
    }

    if (!preferApproximateMapping && source === this.editorScroller && target === this.previewContainer) {
      const nextScrollTop = this.getPreviewScrollTopForEditorLine();
      if (nextScrollTop !== null) {
        this.setScrollTop(target, nextScrollTop);
        return;
      }
    }

    if (source === this.previewContainer && target === this.editorScroller) {
      const targetLine = this.getEditorLineNumberForPreviewScroll();
      if (targetLine !== null) {
        this.lockScrollTarget(target);
        this.scrollEditorToLine?.(targetLine, VIEWPORT_FOCUS_RATIO);
        return;
      }
    }

    const sourceRange = getScrollableRange(source);
    const targetRange = getScrollableRange(target);
    const scrollRatio = sourceRange > 0 ? source.scrollTop / sourceRange : 0;
    const nextScrollTop = targetRange > 0 ? targetRange * scrollRatio : 0;

    this.setScrollTop(target, nextScrollTop);
  }

  setScrollTop(target, nextScrollTop) {
    this.lockScrollTarget(target);
    target.scrollTop = clampScrollTop(nextScrollTop);
  }

  lockScrollTarget(target) {
    cancelAnimationFrame(this.scrollUnlockFrames.get(target));
    // CodeMirror can adjust scroll position during its next layout measurement.
    // Keep that adjustment from feeding back into the pane being scrolled.
    this.scrollUnlockFrames.set(target, requestAnimationFrame(() => {
      this.scrollUnlockFrames.set(target, requestAnimationFrame(() => {
        this.scrollUnlockFrames.delete(target);
      }));
    }));
  }

  getPreviewScrollTopForEditorLine() {
    if (isNearTopOfScrollRange(this.editorScroller)) {
      return 0;
    }

    const lineNumber = this.getEditorLineNumber?.();
    if (!Number.isFinite(lineNumber)) {
      return null;
    }

    const blocks = this.getPreviewBlocks();
    if (blocks.length === 0 || !this.previewContainer) {
      return null;
    }

    const { block, index } = this.findBlockForLine(blocks, lineNumber);
    const previewSpan = this.getPreviewSpan(blocks, index);
    const sourceSpan = Math.max(block.end - block.start, 1);
    const progress = clamp((lineNumber - block.start) / sourceSpan, 0, 1);
    const maxScrollTop = getScrollableRange(this.previewContainer);
    const focusOffset = getViewportFocusOffset(this.previewContainer);

    return clamp(block.top + (previewSpan * progress) - focusOffset, 0, maxScrollTop);
  }

  getReadingLine() {
    const heading = this.previewHeadingId && document.getElementById(this.previewHeadingId);
    if (heading && this.previewElement.contains(heading)) {
      const offset = heading.getBoundingClientRect().top - this.previewContainer.getBoundingClientRect().top;
      if (offset >= -1 && offset < this.previewContainer.clientHeight) return Number(heading.dataset.sourceLine);
    }
    // A preview-only layout has no precomputed mapping, even for large files.
    if (this.previewContainer && this.previewElement) {
      this.previewBlocks ??= this.buildPreviewBlocks();
    }
    return this.getEditorLineNumberForPreviewScroll(1);
  }

  getEditorLineNumberForPreviewScroll(focusOffset = null) {
    if (!this.previewContainer) {
      return null;
    }

    const blocks = this.getPreviewBlocks();
    if (blocks.length === 0) {
      return null;
    }

    const previewTop = this.previewContainer.scrollTop + (focusOffset ?? getViewportFocusOffset(this.previewContainer));
    const { block, index } = this.findBlockForScrollTop(blocks, previewTop);
    const previewSpan = this.getPreviewSpan(blocks, index);
    const sourceSpan = Math.max(block.end - block.start, 1);
    const progress = previewSpan > 0 ? clamp((previewTop - block.top) / previewSpan, 0, 1) : 0;

    return Math.round(block.start + (sourceSpan * progress));
  }

  getPreviewBlocks() {
    if (this.previewBlocks) {
      return this.previewBlocks;
    }

    if (!this.previewContainer || !this.previewElement) {
      return [];
    }

    if (this.largeDocumentMode) {
      return [];
    }

    this.previewBlocks = this.buildPreviewBlocks();
    return this.previewBlocks;
  }

  buildPreviewBlocks() {
    const origin = this.previewContainer.getBoundingClientRect().top - this.previewContainer.scrollTop;
    const elements = this.previewElement.querySelectorAll(SOURCE_BLOCK_SELECTOR);
    // Matches are in document order. A container's first matching descendant
    // must be the very next match, so we can skip measuring the container.
    const blocks = [];
    const containers = [];
    for (let i = 0; i < elements.length; i++) {
      const element = elements[i];
      const start = Number.parseInt(element.getAttribute('data-source-line'), 10);
      if (!Number.isFinite(start)) continue;
      const group = element.contains(elements[i + 1]) ? containers : blocks;
      group.push({ element, start });
    }
    const resolvedBlocks = blocks.length ? blocks : containers;
    for (const block of resolvedBlocks) {
      const end = Number.parseInt(block.element.getAttribute('data-source-line-end'), 10);
      const rect = block.element.getBoundingClientRect();
      block.end = Number.isFinite(end) ? Math.max(end, block.start + 1) : block.start + 1;
      block.height = rect.height;
      block.top = rect.top - origin;
    }
    resolvedBlocks.sort((left, right) => (
      left.top - right.top || left.start - right.start || left.end - right.end
    ));

    return resolvedBlocks.filter((block, index) => {
      const previousBlock = resolvedBlocks[index - 1];
      return !previousBlock
        || Math.abs(previousBlock.top - block.top) > 1
        || previousBlock.start !== block.start
        || previousBlock.end !== block.end;
    });
  }

  getBlockIndex(blocks) {
    const cached = this.blockIndexes.get(blocks);
    if (cached) return cached;

    // Each boundary separates two blocks. Overlapping blocks can end out of
    // order, so use the furthest end so far to preserve the first match.
    const boundaryCount = Math.max(0, blocks.length - 1);
    const scrollEnds = new Float64Array(boundaryCount);
    let lineStarts = new Float64Array(boundaryCount);
    let scrollEnd = -Infinity;
    for (let i = 0; i < boundaryCount; i++) {
      const block = blocks[i];
      scrollEnd = Math.max(scrollEnd, block.top + this.getPreviewSpan(blocks, i));
      scrollEnds[i] = scrollEnd;
      const nextStart = blocks[i + 1].start;
      if (block.end > nextStart) lineStarts = null;
      if (lineStarts) lineStarts[i] = nextStart;
    }
    const index = { lineStarts, scrollEnds };
    this.blockIndexes.set(blocks, index);
    return index;
  }

  findBlockForLine(blocks, lineNumber) {
    const { lineStarts } = this.getBlockIndex(blocks);
    if (lineStarts) {
      const index = upperBound(lineStarts, lineNumber);
      return { block: blocks[index], index };
    }

    // Nested and reordered ranges still need the most specific match.
    let matchedBlock = null;
    let matchedIndex = -1;

    for (let index = 0; index < blocks.length; index += 1) {
      const block = blocks[index];
      if (lineNumber >= block.start && lineNumber < block.end) {
        if (!matchedBlock) {
          matchedBlock = block;
          matchedIndex = index;
          continue;
        }

        const matchedSpan = matchedBlock.end - matchedBlock.start;
        const candidateSpan = block.end - block.start;
        if (candidateSpan < matchedSpan || (candidateSpan === matchedSpan && block.start >= matchedBlock.start)) {
          matchedBlock = block;
          matchedIndex = index;
        }
      }
    }

    if (matchedBlock) {
      return { block: matchedBlock, index: matchedIndex };
    }

    let fallbackIndex = 0;
    for (let index = 0; index < blocks.length; index += 1) {
      if (blocks[index].start > lineNumber) {
        break;
      }

      fallbackIndex = index;
    }

    return { block: blocks[fallbackIndex], index: fallbackIndex };
  }

  findBlockForScrollTop(blocks, scrollTop) {
    const index = upperBound(this.getBlockIndex(blocks).scrollEnds, scrollTop);
    return { block: blocks[index], index };
  }

  getPreviewSpan(blocks, index) {
    if (!this.previewContainer) {
      return 1;
    }

    const currentBlock = blocks[index];
    const nextBlock = blocks[index + 1];
    const fallbackSpan = currentBlock.height;

    if (!nextBlock) {
      const maxScrollTop = getScrollableRange(this.previewContainer);
      return Math.max(maxScrollTop - currentBlock.top + this.previewContainer.clientHeight, fallbackSpan, 1);
    }

    return Math.max(nextBlock.top - currentBlock.top, fallbackSpan, 1);
  }
}

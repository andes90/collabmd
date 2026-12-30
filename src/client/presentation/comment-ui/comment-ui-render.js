import {
  createCommentOverviewThread,
  formatAnchorLabel,
  getLatestGroupMessage,
} from './comment-ui-shared.js';

/**
 * @typedef {object} CommentUiRenderContext
 * @property {boolean} supported
 * @property {boolean} drawerOpen
 * @property {Array<any>} threads
 * @property {any} session
 * @property {any} activeCard
 * @property {HTMLElement | null} commentSelectionButton
 * @property {HTMLElement | null} commentsToggleButton
 * @property {HTMLElement | null} commentsDrawer
 * @property {HTMLElement | null} commentsDrawerList
 * @property {HTMLElement | null} commentsDrawerEmpty
 * @property {HTMLElement | null} cardRoot
 * @property {{ matches: boolean }} mobileBreakpointQuery
 * @property {HTMLElement | null} pendingCardFocusElement
 * @property {any} reactionPicker
 * @property {() => Array<any>} getThreadGroups
 * @property {() => void} renderToolbar
 * @property {() => void} renderDrawer
 * @property {() => void} renderCard
 * @property {() => void} scheduleLayoutRefresh
 * @property {(value: number) => string} formatTimestamp
 * @property {(group: any, options: { anchor: any, origin: string, sourceRect: DOMRect }) => void} openThreadGroup
 */

/** @this {CommentUiRenderContext} */
function render() {
  this.renderToolbar();
  this.renderDrawer();
  this.renderCard();
  this.scheduleLayoutRefresh();
}

/** @this {CommentUiRenderContext} */
function renderToolbar() {
  const totalCount = this.threads.length;
  const showControls = this.supported && Boolean(this.session);
  this.commentSelectionButton?.classList.toggle('hidden', !showControls);
  this.commentsToggleButton?.classList.toggle('hidden', !this.supported);
  if (this.commentSelectionButton && this.commentSelectionButton.disabled !== !this.selectionAnchor) {
    this.commentSelectionButton.disabled = !this.selectionAnchor;
  }
  if (this.commentsToggleButton) {
    this.commentsToggleButton.classList.toggle('active', this.drawerOpen);
    const expanded = String(this.drawerOpen);
    if (this.commentsToggleButton.getAttribute('aria-expanded') !== expanded) {
      this.commentsToggleButton.setAttribute('aria-expanded', expanded);
    }
    const label = totalCount > 0 ? `Comments ${totalCount}` : 'Comments';
    const labelElement = this.commentsToggleButton.querySelector('.ui-action-label') ?? this.commentsToggleButton;
    if (labelElement.textContent !== label) labelElement.textContent = label;
  }
}

/** @this {CommentUiRenderContext} */
function renderDrawer() {
  if (!this.commentsDrawer || !this.commentsDrawerList) {
    return;
  }

  this.commentsDrawer.classList.toggle('hidden', !this.supported || !this.drawerOpen);
  if (!this.supported || !this.drawerOpen) {
    return;
  }

  const list = this.commentsDrawerList;
  const items = Array.from(list.children);
  const groups = this.getThreadGroups();
  this.commentsDrawerEmpty?.classList.toggle('hidden', groups.length > 0);
  items.slice(groups.length).forEach((item) => item.remove());

  groups.forEach((group, index) => {
    const latestMessage = getLatestGroupMessage(group);
    const messageCount = group.threads.reduce(
      (count, thread) => count + (Array.isArray(thread.messages) ? thread.messages.length : 0),
      0,
    );
    const preview = {
      authorName: latestMessage?.userName || group.threads[0]?.createdByName || 'Anonymous',
      lineLabel: formatAnchorLabel(group.anchor),
      messageCount,
      previewBody: latestMessage?.body || '',
      quote: group.anchor?.quote || group.anchor?.excerpt || 'Source anchored comment',
      timestamp: latestMessage?.createdAt,
    };
    // Source edits can move an anchor without changing its visible Markdown preview.
    const existing = items[index];
    const active = this.activeCard?.groupKey === group.key;
    if (
      existing?.commentGroup?.key === group.key
      && Object.keys(preview).every((key) => existing.commentPreview[key] === preview[key])
    ) {
      existing.commentGroup = group;
      existing.classList.toggle('is-active', active);
      return;
    }

    const button = createCommentOverviewThread({
      ...preview,
      buttonClassName: 'comment-overview-thread comments-drawer-item',
      footerClassName: 'comment-overview-thread-footer comments-drawer-item-footer',
      headerClassName: 'comment-overview-thread-header comments-drawer-item-header',
      lineClassName: 'comment-overview-thread-line comments-drawer-item-title',
      previewClassName: 'comment-markdown comment-overview-thread-preview comments-drawer-item-preview',
      quoteClassName: 'comment-overview-thread-quote comments-drawer-item-quote',
      timestamp: this.formatTimestamp(preview.timestamp),
    });
    button.commentGroup = group;
    button.commentPreview = preview;
    button.classList.toggle('is-active', active);
    button.addEventListener('pointerdown', (event) => {
      event.preventDefault();
    });
    button.addEventListener('click', () => {
      const currentGroup = button.commentGroup;
      this.onNavigateToLine?.(currentGroup.anchor?.startLine ?? 1);
      if (this.mobileBreakpointQuery?.matches) {
        this.setDrawerOpen(false);
      }
      this.openThreadGroup(currentGroup, {
        anchor: currentGroup.anchor,
        origin: 'editor',
        sourceRect: this.session?.getCommentAnchorClientRect?.(currentGroup.anchor)
          ?? button.getBoundingClientRect(),
      });
    });
    if (existing) {
      existing.replaceWith(button);
    } else {
      list.appendChild(button);
    }
  });
}

/** @this {CommentUiRenderContext} */
function formatTimestamp(value) {
  if (!Number.isFinite(value)) {
    return '';
  }

  try {
    return this.timeFormatter.format(new Date(value));
  } catch {
    return '';
  }
}

export const commentUiRenderMethods = {
  formatTimestamp,
  render,
  renderDrawer,
  renderToolbar,
};

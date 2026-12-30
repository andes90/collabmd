import { commentUiCardMethods } from './comment-ui/comment-ui-card.js';
import { commentUiLayoutMethods } from './comment-ui/comment-ui-layout.js';
import { commentUiRenderMethods } from './comment-ui/comment-ui-render.js';
import { commentUiStateMethods } from './comment-ui/comment-ui-state.js';
import { createPreviewSelection, isTextSelectionAnchor } from './comment-ui/comment-ui-shared.js';

export class CommentUiController {
  constructor({
    commentSelectionButton,
    commentsDrawer,
    commentsDrawerEmpty,
    commentsDrawerList,
    commentsToggleButton,
    editorContainer,
    mobileBreakpointQuery = window.matchMedia('(max-width: 768px)'),
    onWillOpenDrawer,
    onCreateThread,
    onFormatSelection,
    onNavigateToLine,
    onReplyToThread,
    onToggleReaction,
    onResolveThread,
    previewContainer,
    previewElement,
  }) {
    this.commentSelectionButton = commentSelectionButton;
    this.commentsDrawer = commentsDrawer;
    this.commentsDrawerEmpty = commentsDrawerEmpty;
    this.commentsDrawerList = commentsDrawerList;
    this.commentsToggleButton = commentsToggleButton;
    this.editorContainer = editorContainer;
    this.mobileBreakpointQuery = mobileBreakpointQuery;
    this.onWillOpenDrawer = onWillOpenDrawer;
    this.onCreateThread = onCreateThread;
    this.onFormatSelection = onFormatSelection;
    this.onNavigateToLine = onNavigateToLine;
    this.onReplyToThread = onReplyToThread;
    this.onToggleReaction = onToggleReaction;
    this.onResolveThread = onResolveThread;
    this.previewContainer = previewContainer;
    this.previewElement = previewElement;

    this.currentFile = null;
    this.fileKind = 'markdown';
    this.supported = false;
    this.drawerOpen = false;
    this.threads = [];
    this.selectionAnchor = null;
    this.pendingSelectionAnchor = null;
    this.committedSelectionAnchor = null;
    this.selectionRevealTimer = 0;
    this.pointerSelecting = false;
    this.previewPointerSelecting = false;
    this.pressedSelectionButton = null;
    this.selectionActions = { editor: null, preview: null };
    this.dockSelectionActions = window.matchMedia('(max-width: 768px), (pointer: coarse)');
    this.session = null;
    this.activeCard = null;
    this.hoveredEditorGroupKeys = [];
    this.hoveredEditorGroupKeysSignature = '';
    this.hoveredPreviewGroupKeys = [];
    this.hoveredPreviewGroupKeysSignature = '';
    this.previewHoverRegions = [];
    this.lastPreviewPointerPosition = null;
    this.previewSelection = null;
    this.editorLayer = null;
    this.previewLayer = null;
    this.previewHighlightLayer = null;
    this.cardRoot = null;
    this.commentHighlightSession = null;
    this.commentHighlightSignature = '';
    this.pendingCardFocusElement = null;
    this.reactionPicker = null;
    this.listenerController = null;
    this.layoutFrame = 0;
    this.timeFormatter = new Intl.DateTimeFormat(undefined, {
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      month: 'short',
    });
    this.handleEditorScroll = () => this.scheduleLayoutRefresh();
    this.handlePreviewScroll = () => this.scheduleLayoutRefresh();
    this.handleWindowResize = () => this.scheduleLayoutRefresh();
    this.handlePreviewPointerMove = (event) => {
      this.lastPreviewPointerPosition = { x: event.clientX, y: event.clientY };
      this.updateHoveredPreviewGroups(this.getPreviewGroupKeysAtPoint(event.clientX, event.clientY));
    };
    this.handlePreviewPointerLeave = () => {
      this.lastPreviewPointerPosition = null;
      this.updateHoveredPreviewGroups([]);
    };
    this.handlePreviewFocusIn = (event) => {
      this.updateHoveredPreviewGroups(this.getPreviewGroupKeysForTarget(event.target));
    };
    this.handlePreviewFocusOut = (event) => {
      this.updateHoveredPreviewGroups(this.getPreviewGroupKeysForTarget(event.relatedTarget));
    };
    this.handleDocumentSelectionChange = () => {
      if (this.previewPointerSelecting || this.pressedSelectionButton?.isConnected) return;
      if (this.activeCard?.mode === 'create' && this.activeCard.origin === 'preview') {
        return;
      }
      const selection = window.getSelection();
      let previewSelection = null;
      if (this.supported && this.fileKind === 'markdown' && selection?.rangeCount && !selection.isCollapsed
        && this.previewElement?.contains(selection.anchorNode) && this.previewElement.contains(selection.focusNode)) {
        // Freshly split paragraphs don't have source-line attributes yet.
        // Tiptap already maps their selection to the exact Markdown offsets.
        const anchor = this.session?.getSelectionFormatting?.('preview')
          && this.session.getCurrentSelectionCommentAnchor();
        previewSelection = isTextSelectionAnchor(anchor)
          ? { anchor, range: selection.getRangeAt(0).cloneRange() }
          : createPreviewSelection(selection, this.previewElement, this.session?.getText?.() ?? '');
      }
      if (!previewSelection && !this.previewSelection) {
        return;
      }
      this.previewSelection = previewSelection;
      this.scheduleLayoutRefresh();
    };
    this.handleCommentSelectionButtonPointerDown = (event) => {
      event.preventDefault();
    };
    this.handleEditorPointerDown = (event) => {
      if (event.button !== 0 || event.pointerType === 'touch' || !this.supported || !this.session) {
        return;
      }
      if (!event.target?.closest?.('.cm-editor') || event.target?.closest?.('.comment-editor-layer')) {
        return;
      }

      this.pointerSelecting = true;
      this.clearSelectionRevealTimer();
      if (this.committedSelectionAnchor) {
        this.committedSelectionAnchor = null;
        this.scheduleLayoutRefresh();
      }
    };
    this.handlePreviewPointerDown = (event) => {
      if (event.button !== 0 || event.target.closest('.comment-preview-layer')) return;
      // Mouse drags need to finish before showing a popup under the pointer.
      // Native selection handles can move without a matching pointerup.
      if (event.pointerType === 'touch') return;
      this.previewPointerSelecting = true;
      if (this.previewSelection) {
        this.previewSelection = null;
        this.scheduleLayoutRefresh();
      }
    };
    this.handleDocumentPointerUp = () => {
      if (this.previewPointerSelecting) {
        this.previewPointerSelecting = false;
        this.handleDocumentSelectionChange();
      }
      if (!this.pointerSelecting) {
        return;
      }

      requestAnimationFrame(() => {
        const anchor = this.supported ? (this.session?.getCurrentSelectionCommentAnchor?.() ?? null) : null;
        this.pointerSelecting = false;
        this.selectionAnchor = anchor;
        this.renderToolbar();
        this.pendingSelectionAnchor = isTextSelectionAnchor(anchor) ? anchor : null;
        this.clearSelectionRevealTimer();
        this.committedSelectionAnchor = (
          isTextSelectionAnchor(anchor) && this.activeCard?.mode !== 'create'
        ) ? anchor : null;
        this.scheduleLayoutRefresh();
      });
    };
    this.handleEditorFocusOut = (event) => {
      const nextTarget = event.relatedTarget;
      if (
        nextTarget instanceof Node
        && (
          this.editorContainer?.contains(nextTarget)
          || this.cardRoot?.contains(nextTarget)
          || this.commentSelectionButton?.contains(nextTarget)
        )
      ) {
        return;
      }

      this.clearSelectionRevealTimer();
      this.pendingSelectionAnchor = null;
      this.committedSelectionAnchor = null;
      this.scheduleLayoutRefresh();
    };
    this.handleDocumentPointerDown = (event) => {
      const target = event.target;

      if (this.activeCard && this.cardRoot) {
        if (this.cardRoot.contains(target)) {
          return;
        }
        this.closeCard();
      }

      if (!this.drawerOpen || this.commentsDrawer?.classList.contains('is-pinned')) {
        return;
      }

      if (
        target instanceof Node
        && (
          this.commentsDrawer?.contains(target)
          || this.commentsToggleButton?.contains(target)
        )
      ) {
        return;
      }

      this.closeDrawer();
    };
    const dismissDrawer = () => {
      this.closeDrawer();
      this.commentsToggleButton?.focus();
    };
    this.handleDocumentKeyDown = (event) => {
      if (event.key === 'Escape' && this.reactionPicker) {
        this.reactionPicker = null;
        this.renderCard();
        return;
      }
      if (event.key === 'Escape' && this.activeCard) {
        this.closeCard();
      } else if (event.key === 'Escape' && this.drawerOpen
        && (this.commentsDrawer?.contains(event.target) || event.target === this.commentsToggleButton)) {
        dismissDrawer();
      }
      if (event.key === 'Escape' && this.previewSelection) {
        this.clearPreviewSelection();
      }
      if (event.key === 'Escape' && this.committedSelectionAnchor) {
        this.clearSelectionRevealTimer();
        this.pendingSelectionAnchor = null;
        this.committedSelectionAnchor = null;
        this.scheduleLayoutRefresh();
      }
    };

    this.listenerController = new AbortController();
    const { signal } = this.listenerController;
    this.commentSelectionButton?.addEventListener('pointerdown', this.handleCommentSelectionButtonPointerDown, { signal });
    this.commentSelectionButton?.addEventListener('click', () => {
      this.openComposerForSelection('toolbar');
    }, { signal });
    const drawerClose = this.commentsDrawer?.querySelector('[data-comments-close]');
    drawerClose?.addEventListener('click', dismissDrawer, { signal });
    this.commentsToggleButton?.addEventListener('click', () => {
      this.setDrawerOpen(!this.drawerOpen);
      if (this.drawerOpen) drawerClose?.focus();
    }, { signal });
    this.previewContainer?.addEventListener('scroll', this.handlePreviewScroll, { passive: true, signal });
    this.previewElement?.addEventListener('pointerdown', this.handlePreviewPointerDown, { signal });
    this.previewElement?.addEventListener('pointermove', this.handlePreviewPointerMove, { passive: true, signal });
    this.previewElement?.addEventListener('pointerleave', this.handlePreviewPointerLeave, { signal });
    this.previewElement?.addEventListener('focusin', this.handlePreviewFocusIn, { signal });
    this.previewElement?.addEventListener('focusout', this.handlePreviewFocusOut, { signal });
    this.editorContainer?.addEventListener('pointerdown', this.handleEditorPointerDown, { signal });
    this.editorContainer?.addEventListener('focusout', this.handleEditorFocusOut, { signal });
    window.addEventListener('resize', this.handleWindowResize, { signal });
    this.dockSelectionActions.addEventListener('change', this.handleWindowResize, { signal });
    document.addEventListener('pointerup', this.handleDocumentPointerUp, { signal });
    document.addEventListener('pointercancel', this.handleDocumentPointerUp, { signal });
    document.addEventListener('pointerdown', this.handleDocumentPointerDown, { signal });
    document.addEventListener('keydown', this.handleDocumentKeyDown, { signal });
    document.addEventListener('selectionchange', this.handleDocumentSelectionChange, { signal });
  }

  destroy() {
    if (this.layoutFrame) {
      cancelAnimationFrame(this.layoutFrame);
      this.layoutFrame = 0;
    }
    this.attachSession(null);
    this.listenerController?.abort();
    this.listenerController = null;
    this.previewHoverRegions = [];
    this.previewSelection = null;
    this.cardRoot?.remove();
    this.selectionActions.editor?.remove();
    this.selectionActions.preview?.remove();
    this.editorLayer?.remove();
    this.previewLayer?.remove();
    this.pendingCardFocusElement = null;
  }
}

Object.assign(
  CommentUiController.prototype,
  commentUiStateMethods,
  commentUiRenderMethods,
  commentUiLayoutMethods,
  commentUiCardMethods,
);

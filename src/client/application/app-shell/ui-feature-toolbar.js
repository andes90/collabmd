import { isMarkdownFilePath } from '../../../domain/file-kind.js';
import { pickFiles } from '../../browser-utils.js';
import {
  getMarkdownBlockActionLabel,
  getMarkdownBlockMenuActions,
  getMarkdownToolbarAction,
  getMarkdownToolbarIcons,
  INDENT_COMMANDS,
  INLINE_ACTIONS,
  isMarkdownBlockAction,
  markdownToolbarLayout,
} from '../../domain/markdown-toolbar-actions.js';
import { escapeHtml } from '../../domain/vault-utils.js';

const IMAGE_FILE_PICKER_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml';
const DEFAULT_BLOCK_ACTION = 'paragraph';

function normalizeToolbarAction(action) {
  if (action === 'heading') {
    return 'heading-2';
  }

  return String(action ?? '').trim();
}

function renderToolbarButtons(actions, attribute = 'data-markdown-action') {
  return actions.map((item) => (
    `<button type="button" class="ui-icon-button ui-icon-button--toolbar ui-toolbar-action" ${item.commandId
      ? `data-editor-command="${escapeHtml(item.commandId)}"`
      : `${attribute}="${escapeHtml(item.action)}"`} aria-label="${escapeHtml(item.label)}" title="${escapeHtml(item.title)}">${item.icon}</button>`
  )).join('');
}

function renderBlockMenuMarkup(activeAction) {
  const triggerLabel = escapeHtml(getMarkdownBlockActionLabel(activeAction));
  const icons = getMarkdownToolbarIcons();

  return `
    <div class="markdown-toolbar-block-menu-shell">
      <button
        type="button"
        class="ui-button ui-button--ghost markdown-toolbar-block-trigger"
        data-markdown-block-menu-toggle
        popovertarget="markdownBlockMenuPopover"
        title="Block formatting"
      >
        <span class="markdown-toolbar-block-trigger-label" data-markdown-block-trigger-label>${triggerLabel}</span>
        <span class="markdown-toolbar-block-trigger-icon" aria-hidden="true">${icons.chevronDown}</span>
      </button>
      <div id="markdownBlockMenuPopover" class="markdown-toolbar-popover" popover="auto">
        <div class="markdown-toolbar-menu" data-markdown-block-menu role="menu" aria-label="Block formatting">
          ${renderBlockMenuItemsMarkup(activeAction)}
        </div>
      </div>
    </div>
  `;
}

function renderBlockMenuItemsMarkup(activeAction) {
  return getMarkdownBlockMenuActions().map((item) => {
    const isActive = item.action === activeAction;
    return `
      <button
        type="button"
        class="markdown-toolbar-menu-item${isActive ? ' is-active' : ''}"
        data-markdown-block-action="${escapeHtml(item.action)}"
        role="menuitemradio"
        aria-checked="${isActive ? 'true' : 'false'}"
        title="${escapeHtml(item.title)}"
      >
        <span class="markdown-toolbar-menu-item-label">${escapeHtml(item.label)}</span>
        <span class="markdown-toolbar-menu-item-shortcut">${escapeHtml(item.shortLabel)}</span>
      </button>
    `;
  }).join('');
}

function renderMarkdownToolbarMarkup(activeAction) {
  return markdownToolbarLayout.map((group) => {
    if (group.kind === 'block-menu') {
      return renderBlockMenuMarkup(activeAction);
    }

    return `
      <div class="markdown-toolbar-group${group.mobileOnly ? ' markdown-toolbar-group--mobile-only' : ''}" role="group" aria-label="${escapeHtml(group.groupLabel)}">
        ${renderToolbarButtons(group.actions)}
      </div>
    `;
  }).join('');
}

function getActiveMarkdownBlockAction() {
  const action = normalizeToolbarAction(this._activeMarkdownBlockAction || DEFAULT_BLOCK_ACTION);
  return isMarkdownBlockAction(action) ? action : DEFAULT_BLOCK_ACTION;
}

function renderMarkdownToolbar() {
  const root = this.elements?.markdownToolbar;
  if (!root) {
    return;
  }

  const activeAction = this.getActiveMarkdownBlockAction();
  root.innerHTML = renderMarkdownToolbarMarkup(activeAction);
  if (this.elements.previewFormatting) {
    this.elements.previewFormatting.innerHTML = renderToolbarButtons(INDENT_COMMANDS)
      + renderToolbarButtons(INLINE_ACTIONS, 'data-preview-format');
  }
  this.syncMarkdownToolbarBlockUi();
}

function getMarkdownBlockMenuPopover() {
  return document.getElementById('markdownBlockMenuPopover');
}

function syncMarkdownToolbarBlockUi() {
  const root = this.elements?.markdownToolbar;
  if (!root) {
    return;
  }

  const activeAction = this.getActiveMarkdownBlockAction();
  const actionMeta = getMarkdownToolbarAction(activeAction);
  const label = root.querySelector('[data-markdown-block-trigger-label]');
  if (label) {
    label.textContent = getMarkdownBlockActionLabel(activeAction);
  }

  const toggle = root.querySelector('[data-markdown-block-menu-toggle]');
  if (toggle && actionMeta) {
    toggle.setAttribute('aria-label', `${actionMeta.label}. Block formatting`);
    toggle.setAttribute('title', `${actionMeta.label}. Block formatting`);
  }

  const blockActionItems = root.querySelectorAll('[data-markdown-block-action]');
  blockActionItems.forEach((item) => {
    const itemAction = item.getAttribute('data-markdown-block-action');
    const isActive = itemAction === activeAction;
    item.classList.toggle('is-active', isActive);
    item.setAttribute('aria-checked', isActive ? 'true' : 'false');
  });
}

function setActiveMarkdownBlockAction(action) {
  const normalized = normalizeToolbarAction(action);
  if (!isMarkdownBlockAction(normalized)) {
    return;
  }

  this._activeMarkdownBlockAction = normalized;
  this.syncMarkdownToolbarBlockUi();
}

function isMarkdownBlockMenuOpen() {
  return Boolean(this.getMarkdownBlockMenuPopover()?.matches(':popover-open'));
}

function openMarkdownBlockMenu() {
  const popover = this.getMarkdownBlockMenuPopover();
  if (popover && !popover.matches(':popover-open')) {
    popover.showPopover();
  }
}

function closeMarkdownBlockMenu() {
  const popover = this.getMarkdownBlockMenuPopover();
  if (popover?.matches(':popover-open')) {
    popover.hidePopover();
  }
}

function handleMarkdownToolbarClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) {
    return;
  }

  const editorCommandButton = target.closest('[data-editor-command]');
  const editorCommandId = editorCommandButton?.getAttribute('data-editor-command');
  if (editorCommandId) {
    event.preventDefault();
    this.runEditorCommand(editorCommandId);
    return;
  }


  const blockActionButton = target.closest('[data-markdown-block-action]');
  if (blockActionButton) {
    event.preventDefault();
    const action = blockActionButton.getAttribute('data-markdown-block-action');
    this.closeMarkdownBlockMenu();
    if (action) {
      this.applyMarkdownToolbarAction(action);
    }
    return;
  }

  const button = target.closest('[data-markdown-action]');
  const action = button?.getAttribute('data-markdown-action');
  if (!action) {
    return;
  }

  this.applyMarkdownToolbarAction(action);
}

function handleMarkdownToolbarKeydown(event) {
  if (!this.isMarkdownBlockMenuOpen()) {
    const toggle = event.target instanceof Element
      ? event.target.closest('[data-markdown-block-menu-toggle]')
      : null;
    if (toggle && event.key === 'ArrowDown') {
      event.preventDefault();
      this.openMarkdownBlockMenu();
      this.getMarkdownBlockMenuPopover()?.querySelector('[data-markdown-block-action]')?.focus();
    }
    return;
  }

  const menuItems = Array.from(this.getMarkdownBlockMenuPopover()?.querySelectorAll('[data-markdown-block-action]') ?? []);
  const currentIndex = menuItems.findIndex((item) => item === event.target);
  if (currentIndex < 0) {
    return;
  }

  if (event.key === 'ArrowDown') {
    event.preventDefault();
    menuItems[(currentIndex + 1) % menuItems.length]?.focus();
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    menuItems[(currentIndex - 1 + menuItems.length) % menuItems.length]?.focus();
  }
}


function applyMarkdownToolbarAction(action) {
  if (!this.session || !isMarkdownFilePath(this.currentFilePath)) {
    return;
  }

  if (action === 'image') {
    void this.handleToolbarImageInsert();
    return;
  }

  const normalizedAction = normalizeToolbarAction(action);
  const applied = this.session.applyMarkdownToolbarAction(normalizedAction);
  if (!applied) {
    this.toastController.show('Formatting action is unavailable');
    return;
  }

  if (isMarkdownBlockAction(normalizedAction)) {
    this.setActiveMarkdownBlockAction(normalizedAction);
  }
}

function runEditorCommand(commandId) {
  const ran = this.session?.runEditorCommand?.(commandId);
  if (!ran) {
    this.toastController.show('Editor action is unavailable');
    return false;
  }

  return true;
}

async function handleToolbarImageInsert() {
  const [file] = await pickFiles({ accept: IMAGE_FILE_PICKER_ACCEPT });
  if (!file) {
    return;
  }

  await this.handleEditorImageInsert(file);
}

async function handleEditorImageInsert(file) {
  if (!this.session || !isMarkdownFilePath(this.currentFilePath)) {
    console.warn('[ui] Ignoring image insert because there is no active markdown session.', {
      currentFilePath: this.currentFilePath,
      hasSession: Boolean(this.session),
    });
    return false;
  }

  const activeFilePath = this.currentFilePath;
  const activeSession = this.session;

  try {
    console.debug('[ui] Uploading image attachment.', {
      fileName: file?.name || '',
      size: file?.size ?? null,
      sourcePath: activeFilePath,
      type: file?.type || '',
    });
    const result = await this.vaultApiClient.uploadImageAttachment({
      file,
      fileName: file?.name || '',
      sourcePath: activeFilePath,
    });

    await this.fileExplorer.refresh();

    if (
      this.currentFilePath === activeFilePath
      && this.session
      && this.session === activeSession
      && typeof result?.markdown === 'string'
    ) {
      console.debug('[ui] Inserting uploaded image markdown into the editor.', {
        sourcePath: activeFilePath,
        storedPath: result.path ?? '',
      });
      this.session.insertText(result.markdown);
    }

    return true;
  } catch (error) {
    console.error('[ui] Failed to insert image attachment:', error);
    this.toastController.show(error.message || 'Failed to upload image');
    return false;
  }
}

async function copyCurrentLink() {
  try {
    await navigator.clipboard.writeText(window.location.href);
    this.toastController.show('Link copied');
  } catch {
    this.toastController.show('Failed to copy link');
  }
}

export const uiFeatureToolbarMethods = {
  applyMarkdownToolbarAction,
  copyCurrentLink,
  closeMarkdownBlockMenu,
  getActiveMarkdownBlockAction,
  getMarkdownBlockMenuPopover,
  handleEditorImageInsert,
  handleMarkdownToolbarClick,
  handleMarkdownToolbarKeydown,
  handleToolbarImageInsert,
  isMarkdownBlockMenuOpen,
  openMarkdownBlockMenu,
  renderMarkdownToolbar,
  runEditorCommand,
  setActiveMarkdownBlockAction,
  syncMarkdownToolbarBlockUi,
};

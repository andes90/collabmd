import { isMarkdownFilePath, isMermaidFilePath, isPlantUmlFilePath } from '../../../domain/file-kind.js';
import { resolveApiUrl } from '../../domain/runtime-paths.js';
import { renderWikiEmbed } from '../wiki-embed.js';

let nextEmbed = 0;

// Reuse the preview's own placeholders and loaders while Tiptap keeps
// ownership of the surrounding paragraph and selection.
export function createPreviewEmbed(shell, match) {
  const { previewRenderer, session, elements: { previewContent } } = shell;
  const template = document.createElement('template');
  template.innerHTML = renderWikiEmbed(match, {
    sourceFilePath: shell.currentFilePath,
    attachmentApiPath: resolveApiUrl('/attachment'),
    occurrence: 'editing-' + nextEmbed++,
  });
  const dom = template.content.firstElementChild;
  const reconcile = () => {
    if (session !== shell.session || !session.isEditingPreview()) return;
    if (dom.matches('.excalidraw-embed-placeholder')) {
      shell.excalidrawEmbed.reconcileEmbeds(previewContent, { isLargeDocument: previewRenderer.isLargeDocument });
    } else if (dom.matches('.drawio-embed-placeholder')) shell.drawioEmbed.reconcileEmbeds(previewContent);
    else if (dom.matches('.bases-embed-placeholder')) shell.basesPreview.reconcileEmbeds(previewContent);
    else if (dom.matches('.mermaid-shell')) previewRenderer.mermaidHydrator.enqueueShell(dom);
    else if (dom.matches('.plantuml-shell')) previewRenderer.plantUmlHydrator.enqueueShell(dom);
  };
  // NodeViews are constructed before insertion. Undo and deletion also
  // need to remove any overlay frame associated with the old placeholder.
  queueMicrotask(reconcile);
  return { dom, destroy: () => queueMicrotask(reconcile) };
}

function attachSourceAction(container, label, shell) {
  if (container.querySelector('[data-preview-source-action]')) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'ui-icon-button preview-source-action';
  button.dataset.previewSourceAction = container.localName + '-' + label;
  button.setAttribute('aria-label', label);
  button.title = label;
  // Maximizing moves the shell outside the preview's delegated click handler.
  if (shell) button.addEventListener('click', (event) => {
    if (!container.classList.contains('is-maximized')) return;
    shell.previewRenderer.diagramChrome.cancelActiveShell(container.matches('.mermaid-shell') ? 'mermaid' : 'plantuml');
    startPreviewEdit(shell, event);
  });
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('width', '15');
  icon.setAttribute('height', '15');
  icon.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(icon.namespaceURI, 'path');
  path.setAttribute('d', 'M4 16 17 3l4 4L8 20l-5 1z M14 6l4 4');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '2');
  path.setAttribute('fill', 'none');
  icon.append(path);
  button.append(icon);
  const actions = container.querySelector(':scope > .frontmatter-header, :scope > * > .diagram-preview-toolbar-group--actions');
  const parent = container.matches('ul, ol') ? container.firstElementChild : container;
  if (container.matches('.table-wrapper') || container.querySelector('.diagram-preview-shell')) {
    button.classList.add('preview-source-action--gutter');
    parent.prepend(button);
  } else if (container.matches('blockquote')) {
    container.prepend(button);
  } else {
    (actions ?? parent).append(button);
  }
}

export function attachBlockActions(host, shell) {
  for (const block of host?.children ?? []) {
    if (block.matches('.table-wrapper') && block.querySelector(':scope > table[data-source-line]')) {
      attachSourceAction(block, 'Edit table Markdown');
    } else if (block.matches('[data-source-line][data-source-line-end]')) {
      if (block.matches('.mermaid-shell, .plantuml-shell')) attachSourceAction(block, 'Edit diagram source', shell);
      else if (block.matches('.frontmatter-block')) attachSourceAction(block, 'Edit properties');
      else if (block.matches('blockquote, details, .katex-block, [data-base-source]') || block.querySelector('.task-list-item, .katex, img, iframe, .diagram-preview-shell')) {
        attachSourceAction(block, 'Edit block Markdown');
      }
    }
  }
}

const EDITABLE_BLOCK = ':is(p, h1, h2, h3, h4, h5, h6, li, pre)[data-source-line], .table-wrapper > table[data-source-line] :is(th, td)';

export function hasPreviewSelection(root) {
  const selection = window.getSelection();
  return !selection.isCollapsed && root?.contains(selection.anchorNode);
}

function selectionElement(selection) {
  const node = selection.anchorNode;
  return node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
}

export function formatSelection(shell, origin, action) {
  const { session, elements } = shell;
  if (origin === 'preview') {
    if (shell.visualEditingLocked || shell._staticPreviewDocument || !hasPreviewSelection(elements.previewContent)) return;
    // A touch selection can precede the click that normally opens Tiptap.
    if (!session?.isEditingPreview()) {
      const target = selectionElement(window.getSelection());
      startPreviewEdit(shell, { type: 'selection', target, preventDefault() {} });
    }
  }
  if (session?.getSelectionFormatting(origin)) shell.applyMarkdownToolbarAction(action);
}

function isEditableBlock(block) {
  if (block.matches('td, th')) return !block.closest('blockquote, li');
  if (block.matches('pre')) return Boolean(block.querySelector(':scope > code')) && !block.closest('blockquote, li');
  const quote = block.closest('blockquote');
  if (quote && (!block.matches('[data-preview-render-host] > blockquote > p')
    || quote.dataset.sourceLine !== block.dataset.sourceLine
    || quote.dataset.sourceLineEnd !== block.dataset.sourceLineEnd)) return false;
  return !block.closest('table, .diagram-preview-shell')
    && !block.querySelector(':scope > p, pre, img, iframe, input:not([data-task-checkbox]), .diagram-preview-shell, .katex');
}

function switchTarget(target) {
  if (target.closest('.cm-editor, .preview-source-panel, a, input, summary, button:not([data-preview-source-action])')) return null;
  if (target.closest('.tiptap') && !target.closest('[contenteditable="false"]')) return null;
  return target.closest('[data-preview-source-action]') ?? target.closest(EDITABLE_BLOCK);
}

// Closing the previous editor can replace every rendered node. Resolve the
// clicked block again after the source commit, retaining the click within it.
async function switchPreviewEditor(shell, event) {
  const block = switchTarget(event.target);
  if (!block) return;
  event.preventDefault();
  const { session, elements: { previewContent: host } } = shell;
  // Rich lists can hide their source button. Count only controls for the
  // same kind of block when resolving the target after a render.
  const selector = block.matches('button')
    ? '[data-preview-source-action="' + CSS.escape(block.dataset.previewSourceAction) + '"]'
    : block.localName;
  const index = [...host.querySelectorAll(selector)].indexOf(block);
  const before = block.getBoundingClientRect();
  await session.finishPreviewEdit();
  if (session !== shell.session || session.isEditingPreview() || !host.isConnected) return;
  const target = host.querySelectorAll(selector)[index];
  if (!target) return;
  const after = target.getBoundingClientRect();
  window.getSelection().removeAllRanges();
  startPreviewEdit(shell, {
    type: 'click', target, preventDefault() {},
    clientX: event.clientX + after.left - before.left,
    clientY: event.clientY + after.top - before.top,
  });
}

function sourceActionBlock(action, host) {
  const container = action.closest('[data-preview-render-host] > *');
  if (container?.parentElement !== host) return null;
  return container.matches('.table-wrapper') ? container.querySelector(':scope > table') : container;
}

export function startPreviewEdit(shell, event) {
  const action = event.target.closest('[data-preview-source-action]');
  const diagram = isMermaidFilePath(shell.currentFilePath) || isPlantUmlFilePath(shell.currentFilePath);
  if (!['split', 'preview'].includes(shell.layoutController?.currentView) || shell._staticPreviewDocument
    || shell.visualEditingLocked || !(isMarkdownFilePath(shell.currentFilePath) || (diagram && action))
    || !shell.session?.isInitialSyncComplete?.()
    || shell.session.isEditingPreview() || (!action && event.target.closest('a, button, input, summary, .cm-editor, .preview-column-resizer'))) return;

  const renderer = shell.previewRenderer;
  const host = renderer.renderHost;
  if (!host || renderer.renderedMarkdown !== shell.getPreviewSource()
    || renderer.pendingRenderVersion !== renderer.activeRenderVersion) return;

  const keyboard = event.type === 'keydown';
  const top = shell.elements.previewContainer.getBoundingClientRect().top;
  const selection = window.getSelection();
  const target = selection.isCollapsed ? event.target : selectionElement(selection);
  let block = action ? sourceActionBlock(action, host) : keyboard
    ? [...host.querySelectorAll(EDITABLE_BLOCK)].find((item) => isEditableBlock(item) && item.getBoundingClientRect().bottom > top)
    : target?.closest(EDITABLE_BLOCK);
  if (!block && !renderer.renderedMarkdown && !host.childElementCount) {
    block = document.createElement('p');
    block.dataset.sourceLine = '1';
    block.dataset.sourceLineEnd = '1';
    host.append(block);
  }
  if (!block || !host.contains(block) || (!action && !isEditableBlock(block))) return;
  event.preventDefault();
  const { session } = shell;
  session.editPreview(host, block, event, async (fenceLine) => {
    await renderer.queueRender({ immediate: true });
    if (!fenceLine || session !== shell.session || document.activeElement !== document.body) return;
    // Diagram templates are ready to view. For plain code, select the
    // placeholder in the existing inline editor so typing replaces it.
    const target = host.querySelector(`:scope > pre[data-source-line="${fenceLine}"]`);
    if (target) startPreviewEdit(shell, { type: 'snippet', target, preventDefault() {} });
  });
}

const renderControl = [
  '.preview-heading-fold-button', '.diagram-preview-toolbar button',
  '.excalidraw-embed-btn', '.drawio-embed-btn',
].join(', ');

// Keep the original target mounted through mouseup. In particular a maximized
// diagram must leave the ProseMirror document before moving to the overlay.
async function runRenderControl(shell, button) {
  const { session, elements: { previewContent } } = shell;
  const selector = button.matches('.preview-heading-fold-button') ? '.preview-heading-fold-button'
    : button.matches('.excalidraw-embed-btn, .drawio-embed-btn') ? '.excalidraw-embed-btn, .drawio-embed-btn'
      : '.diagram-preview-toolbar button';
  const index = [...previewContent.querySelectorAll(selector)].indexOf(button);
  const label = button.getAttribute('aria-label');
  await session.finishPreviewEdit();
  if (session !== shell.session || session.isEditingPreview()) return;
  const next = button.isConnected ? button : previewContent.querySelectorAll(selector)[index];
  if (next && (selector === '.preview-heading-fold-button' || next.getAttribute('aria-label') === label)) next.click();
}

export function syncEditingLock(shell) {
  const root = shell.elements.previewContent;
  const host = shell.previewRenderer?.renderHost;
  const editable = !shell.visualEditingLocked && !shell._staticPreviewDocument && isMarkdownFilePath(shell.currentFilePath);
  root?.classList.toggle('preview-editable', editable && shell.previewRenderer?.renderedMarkdown === '' && !host?.childElementCount);
  for (const block of host?.querySelectorAll(EDITABLE_BLOCK) ?? []) {
    block.classList.toggle('preview-editable', editable && isEditableBlock(block));
  }
  for (const input of root?.querySelectorAll('input[data-task-checkbox]') ?? []) {
    input.disabled = Boolean(shell.visualEditingLocked || shell._staticPreviewDocument);
  }
  for (const action of root?.querySelectorAll('[data-preview-source-action]') ?? []) {
    action.classList.toggle('hidden', Boolean(shell.visualEditingLocked));
  }
}

export function bindPreviewEditing(shell) {
  const { previewLock, previewFormatting } = shell.elements;
  previewLock?.addEventListener('click', () => {
    shell.session?.finishPreviewEdit?.();
    shell.commentUi?.clearPreviewSelection?.();
    shell.visualEditingLocked = !shell.visualEditingLocked;
    previewLock.setAttribute('aria-pressed', String(shell.visualEditingLocked));
    previewLock.title = shell.visualEditingLocked ? 'Unlock visual editing' : 'Lock visual editing';
    previewLock.setAttribute('aria-label', previewLock.title);
    syncEditingLock(shell);
  });
  const syncIndentControls = () => {
    if (!previewFormatting || !shell.mobileBreakpointQuery?.matches) return;
    const target = selectionElement(window.getSelection());
    const inside = target && shell.elements.previewContent.contains(target);
    const item = inside && target.closest('.tiptap[contenteditable="true"] li');
    const code = inside && target.closest('.cm-content');
    previewFormatting.toggleAttribute('data-indent', Boolean(item || code));
    if (!item && !code) return;
    const indent = previewFormatting.querySelector('[data-editor-command="indentMore"]');
    if (indent) indent.disabled = !code && !item.previousElementSibling;
  };
  document.addEventListener('selectionchange', syncIndentControls);
  shell.mobileBreakpointQuery?.addEventListener?.('change', syncIndentControls);
  previewFormatting?.addEventListener('pointerdown', (event) => event.preventDefault());
  previewFormatting?.addEventListener('click', (event) => {
    if (!shell.session?.isEditingPreview()) return;
    const button = event.target.closest('button');
    if (button?.dataset.editorCommand) {
      shell.runEditorCommand(button.dataset.editorCommand);
      syncIndentControls();
    } else if (button?.dataset.previewFormat) shell.applyMarkdownToolbarAction(button.dataset.previewFormat);
  });

  shell.elements.previewContent?.addEventListener('click', (event) => {
    if (!shell.session?.isEditingPreview?.()) return;
    const button = event.target.closest(renderControl);
    if (!button || button.hasAttribute('data-preview-source-action')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void runRenderControl(shell, button);
  }, true);
  shell.elements.previewContent?.addEventListener('mousedown', (event) => {
    if (!shell.session?.isEditingPreview?.()) return;
    if (event.target.closest(renderControl) || event.target.closest('.preview-code-copy-button') || switchTarget(event.target)) {
      event.preventDefault();
    }
  }, true);

  shell.elements.previewContent?.addEventListener('click', (event) => {
    shell.handlePreviewContentClick?.(event);
    if (event.defaultPrevented) return;
    if (shell.session?.isEditingPreview?.()) void switchPreviewEditor(shell, event);
    else startPreviewEdit(shell, event);
  });
}

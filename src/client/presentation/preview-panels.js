const MIN_WIDTH = 240;
const MAX_WIDTH = 480;
const KEYBOARD_STEP = 16;

// Text reflows in Read mode. Keep the first visible block at the same vertical offset.
export function captureReadingPosition(container) {
  if (!container?.scrollTop || !container.closest('[data-view="preview"]')) return null;
  const top = container.getBoundingClientRect().top;
  const host = container.querySelector('[data-preview-render-host="true"]');
  if (!host) return null;
  // Top-level Markdown blocks flow vertically. Folded sections have no layout box.
  const blocks = host.querySelectorAll(':scope > :not([hidden])');
  let lo = 0;
  let hi = blocks.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (blocks[mid].getBoundingClientRect().bottom <= top) lo = mid + 1;
    else hi = mid;
  }
  const block = blocks[lo];
  if (!block) return null;
  const before = block.getBoundingClientRect().top;
  return () => {
    // WebKit truncates fractional offsets, which accumulates drift on repeated resizes.
    if (block.isConnected) container.scrollTop = Math.round(container.scrollTop + block.getBoundingClientRect().top - before);
  };
}

function initializePreviewWidth(layout, container, preferences, mobile) {
  const menu = layout.querySelector('#previewWidth');
  const buttons = menu.querySelectorAll('button');
  const apply = (width) => {
    layout.dataset.previewWidth = width;
    for (const button of buttons) {
      button.setAttribute('aria-pressed', String(button.value === width));
    }
  };
  apply(preferences.getPreviewWidth());
  for (const button of buttons) {
    button.addEventListener('click', (event) => {
      const restore = captureReadingPosition(container);
      apply(button.value);
      restore?.();
      preferences.setPreviewWidth(button.value);
      menu.hidePopover();
      if (event.detail === 0) layout.querySelector('[popovertarget="previewWidth"]')?.focus({ preventScroll: true });
    });
  }
  mobile.addEventListener('change', () => menu.hidePopover());
}

export function initializePreviewPanels(layout, preferences, mobile) {
  const preview = layout.querySelector('.preview-pane');
  const container = preview.querySelector('.preview-container');
  initializePreviewWidth(layout, container, preferences, mobile);
  const panels = Array.from(layout.querySelectorAll('[data-preview-panel]'), (panel) => {
    const name = panel.dataset.previewPanel;
    const pin = panel.querySelector('.preview-panel-pin');
    const handle = panel.querySelector('.preview-panel-resizer');
    const state = preferences.getPreviewPanel(name);
    let maxWidth;
    let drag = null;

    const sync = () => {
      // Keep room for both document panes, including when the file sidebar is expanded.
      const split = layout.dataset.view === 'split';
      const available = layout.clientWidth - (split ? 560 : 300);
      const canDock = !mobile.matches && available >= MIN_WIDTH;
      const docked = canDock && state.pinned;
      panel.classList.toggle('is-pinned', docked);
      pin.hidden = !canDock;
      pin.setAttribute('aria-pressed', String(docked));
      pin.title = `${docked ? 'Unpin' : 'Pin'} ${name}`;
      maxWidth = Math.min(MAX_WIDTH, docked ? available : preview.clientWidth - 24);
      if (!split) maxWidth = Math.min(maxWidth, available);
      handle.hidden = mobile.matches || maxWidth <= MIN_WIDTH;
      const variable = `--preview-floating-${name}-width`;
      if (state.width || docked) {
        const width = Math.max(MIN_WIDTH, Math.min(maxWidth, state.width ?? 300));
        layout.style.setProperty(variable, `${width}px`);
      } else {
        layout.style.removeProperty(variable);
      }
      handle.setAttribute('aria-valuemin', String(MIN_WIDTH));
      handle.setAttribute('aria-valuemax', String(Math.max(MIN_WIDTH, maxWidth)));
      const actual = panel.offsetWidth;
      if (actual && !handle.hidden) {
        handle.setAttribute('aria-valuenow', String(actual));
        handle.setAttribute('aria-valuetext', `${actual} pixels`);
      }
    };

    const resize = (width) => {
      const restore = drag ? drag.restore : captureReadingPosition(container);
      state.width = Math.max(MIN_WIDTH, Math.min(maxWidth, Math.round(width)));
      sync();
      restore?.();
    };
    const save = () => preferences.setPreviewPanel(name, state);
    pin.addEventListener('click', () => {
      const restore = captureReadingPosition(container);
      state.pinned = !state.pinned;
      sync();
      restore?.();
      save();
    });
    handle.addEventListener('keydown', (event) => {
      const widths = {
        ArrowLeft: panel.offsetWidth + KEYBOARD_STEP,
        ArrowRight: panel.offsetWidth - KEYBOARD_STEP,
        Home: MIN_WIDTH,
        End: maxWidth,
      };
      if (!Object.hasOwn(widths, event.key)) return;
      event.preventDefault();
      resize(widths[event.key]);
      save();
    });
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || drag) return;
      drag = { id: event.pointerId, x: event.clientX, width: panel.offsetWidth, restore: captureReadingPosition(container) };
      handle.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    handle.addEventListener('pointermove', (event) => {
      if (drag?.id === event.pointerId) resize(drag.width + drag.x - event.clientX);
    });
    handle.addEventListener('lostpointercapture', (event) => {
      if (drag?.id !== event.pointerId) return;
      drag = null;
      save();
    });
    return sync;
  });
  const syncAll = () => panels.forEach((sync) => sync());
  const observer = new ResizeObserver(syncAll);
  observer.observe(layout);
  observer.observe(preview);
  layout.querySelectorAll('[data-preview-panel]').forEach((panel) => observer.observe(panel));
  mobile.addEventListener('change', syncAll);
  return syncAll;
}

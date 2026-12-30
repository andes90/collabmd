const GEAR_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>';

/**
 * Maps stored preferences onto documentElement data attributes so layered CSS
 * can react without re-rendering. `subtle` highlights and table wrapping are
 * the CSS defaults; only non-default states need attributes.
 */
export function applyDisplayPreferencesToDocument(documentElement, {
  commentHighlight = 'subtle',
  tableWrap = true,
}) {
  documentElement.dataset.commentHighlight = commentHighlight === 'author' ? 'author' : 'subtle';
  documentElement.dataset.tableWrap = tableWrap ? 'on' : 'off';
}

export class SettingsController {
  constructor({ closeToolbarMenu, dialog, preferences, tableWrapCheckbox, commentHighlightSelect, onChange, trigger }) {
    this.closeToolbarMenu = closeToolbarMenu;
    this.dialog = dialog;
    this.preferences = preferences;
    this.tableWrapCheckbox = tableWrapCheckbox;
    this.commentHighlightSelect = commentHighlightSelect;
    this.onChange = onChange;
    this.trigger = trigger;

    this.applyToDocument();
    this.trigger?.querySelector('[data-settings-icon]')?.insertAdjacentHTML('afterbegin', GEAR_ICON);
    this.trigger?.addEventListener('click', () => this.open());
    this.dialog?.addEventListener('close', () => {
      this.trigger?.focus?.();
    });
    this.dialog?.addEventListener('click', (event) => {
      if (event.target?.closest?.('[data-user-settings-close]')) {
        this.dialog.close();
        return;
      }
      // Clicks on the backdrop area of a modal dialog land on the dialog itself.
      if (event.target === this.dialog) {
        const rect = this.dialog.getBoundingClientRect();
        if (
          event.clientX < rect.left || event.clientX > rect.right
          || event.clientY < rect.top || event.clientY > rect.bottom
        ) {
          this.dialog.close();
        }
      }
    });
    this.dialog?.addEventListener('change', (event) => this.handleControlChange(event));
  }

  getSettings() {
    return {
      commentHighlight: this.preferences.getCommentHighlightMode(),
      tableWrap: this.preferences.getTableWrapEnabled(),
    };
  }

  applyToDocument() {
    applyDisplayPreferencesToDocument(document.documentElement, this.getSettings());
  }

  open() {
    this.closeToolbarMenu?.();
    this.syncControls();
    this.dialog?.showModal?.();
  }

  syncControls() {
    const settings = this.getSettings();
    if (this.tableWrapCheckbox) {
      this.tableWrapCheckbox.checked = settings.tableWrap;
    }
    if (this.commentHighlightSelect) {
      this.commentHighlightSelect.value = settings.commentHighlight;
    }
  }

  handleControlChange(event) {
    const target = event.target;
    if (target === this.tableWrapCheckbox) {
      this.preferences.setTableWrapEnabled(target.checked);
    } else if (target === this.commentHighlightSelect) {
      this.preferences.setCommentHighlightMode(target.value);
    } else {
      return;
    }

    this.applyToDocument();
    this.onChange?.(this.getSettings());
  }
}

import { revealDisclosureAncestors } from '../browser-utils.js';

const PREVIEW_SCROLL_INPUT_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'];

export class OutlineController {
  constructor({
    mobileBreakpointQuery = window.matchMedia('(max-width: 768px)'),
    onNavigateToHeading,
    onWillOpen,
  } = {}) {
    this.outlineOpen = false;
    this.activeHeadingFrame = null;
    this.headings = [];
    this.collapsedHeadings = new Set();
    this.pinnedHeadingId = null;
    this.userScrolledSincePin = false;
    this.onNavigateToHeading = onNavigateToHeading;
    this.onWillOpen = onWillOpen;
    this.panel = document.getElementById('outlinePanel');
    this.closeButton = document.getElementById('outlineClose');
    this.filter = document.getElementById('outlineFilter');
    this.empty = document.getElementById('outlineEmpty');
    this.navigation = document.getElementById('outlineNav');
    this.previewContainer = document.getElementById('previewContainer');
    this.toggleButton = document.getElementById('outlineToggle');
    this.mobileBreakpointQuery = mobileBreakpointQuery;
    this.handlePreviewScroll = () => this.scheduleActiveHeadingUpdate();
    this.handlePreviewScrollInput = () => {
      this.userScrolledSincePin = true;
    };
    this.handleDocumentPointerDown = (event) => {
      if (!this.outlineOpen) {
        return;
      }

      const target = event.target;
      if (
        target instanceof Node
        && (
          this.panel?.contains(target)
          || this.toggleButton?.contains(target)
        )
      ) {
        return;
      }

      this.close();
    };
  }

  initialize() {
    this.toggleButton?.addEventListener('click', () => this.toggle());
    const dismiss = () => {
      this.close();
      this.toggleButton?.focus();
    };
    this.closeButton?.addEventListener('click', dismiss);
    this.panel?.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (this.filter.value) {
          this.filter.value = '';
          this.filterHeadings();
          this.filter.focus();
        } else {
          dismiss();
        }
      } else if (event.key === 'Enter' && event.target === this.filter) {
        event.preventDefault();
        this.navigation.querySelector('.outline-row:not([hidden]) .outline-item')?.click();
      }
    });
    this.filter?.addEventListener('input', () => this.filterHeadings());
    document.addEventListener('pointerdown', this.handleDocumentPointerDown);
  }

  toggle() {
    this.setOpenState(!this.outlineOpen);
    if (this.outlineOpen) this.closeButton?.focus();
  }

  close() {
    this.setOpenState(false);
  }

  setOpenState(nextState) {
    if (nextState === this.outlineOpen) return;
    const anchor = this.getReadingAnchor();
    if (nextState) {
      this.onWillOpen?.();
    }

    this.outlineOpen = nextState;
    this.panel?.classList.toggle('hidden', !this.outlineOpen);
    this.toggleButton?.classList.toggle('active', this.outlineOpen);
    this.panel?.setAttribute('aria-hidden', String(!this.outlineOpen));
    this.toggleButton?.setAttribute('aria-expanded', String(this.outlineOpen));

    // In Read mode the text reflows beside the panel. Keep the first visible block in place.
    if (anchor) {
      this.previewContainer.scrollTop += anchor.block.getBoundingClientRect().top - anchor.top;
    }

    if (this.outlineOpen) {
      this.refresh();
      return;
    }

    if (this.filter) this.filter.value = '';
    this.navigation?.replaceChildren();
    this.cleanup();
  }

  getReadingAnchor() {
    const container = this.previewContainer;
    if (!container?.scrollTop || this.mobileBreakpointQuery.matches || !container.closest('[data-view="preview"]')) {
      return null;
    }
    const top = container.getBoundingClientRect().top;
    const host = container.querySelector('[data-preview-render-host="true"]');
    for (const block of host?.children ?? []) {
      const rect = block.getBoundingClientRect();
      if (rect.bottom > top) return { block, top: rect.top };
    }
    return null;
  }

  filterHeadings({ revealActive = true } = {}) {
    const query = this.filter.value.trim().toLowerCase();
    let matches = 0;
    let collapsedLevel = 0;
    for (const row of this.navigation.children) {
      const item = row.querySelector('.outline-item');
      const level = Number(item.dataset.level);
      const fold = row.querySelector('.outline-fold');
      if (level <= collapsedLevel) collapsedLevel = 0;
      row.hidden = query ? !item.textContent.toLowerCase().includes(query) : collapsedLevel > 0;
      if (fold) {
        const collapsed = this.collapsedHeadings.has(item.dataset.target);
        fold.hidden = Boolean(query);
        fold.setAttribute('aria-expanded', String(!collapsed));
        if (!row.hidden && collapsed) collapsedLevel = level;
      }
      if (!row.hidden) matches++;
    }
    this.empty.hidden = matches > 0;
    if (!matches) {
      this.empty.textContent = this.navigation.childElementCount ? 'No matching headings' : 'No headings found';
    }
    if (!query && revealActive) this.navigation.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }

  refresh() {
    if (!this.navigation) {
      return;
    }

    if (!this.outlineOpen) {
      this.cleanup();
      return;
    }

    const previewContent = document.getElementById('previewContent');
    const headings = previewContent?.querySelectorAll('h1, h2, h3, h4, h5, h6') ?? [];

    const focusedId = this.navigation.contains(document.activeElement) ? document.activeElement.dataset.target : null;
    const rows = Array.from(headings, (heading, index) => {
      if (!heading.id) {
        heading.id = `heading-${index}-${heading.textContent.trim().toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 40)}`;
      }

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'outline-item';
      button.dataset.level = heading.tagName[1];
      button.dataset.target = heading.id;
      if (heading.dataset.sourceLine) button.dataset.sourceLine = heading.dataset.sourceLine;
      button.textContent = heading.textContent.trim();
      button.addEventListener('click', () => {
        this.navigateToHeading(heading, heading.id, { behavior: 'auto' });

        if (this.mobileBreakpointQuery.matches) {
          this.close();
          this.toggleButton?.focus();
        }
      });
      const row = document.createElement('div');
      row.className = 'outline-row';
      row.dataset.level = button.dataset.level;
      const next = headings[index + 1];
      if (next && Number(next.tagName[1]) > Number(button.dataset.level)) {
        const fold = document.createElement('button');
        fold.type = 'button';
        fold.className = 'outline-fold';
        fold.dataset.target = heading.id;
        fold.setAttribute('aria-label', `Subheadings of ${button.textContent}`);
        fold.addEventListener('click', () => {
          if (!this.collapsedHeadings.delete(heading.id)) this.collapsedHeadings.add(heading.id);
          this.filterHeadings({ revealActive: false });
        });
        row.appendChild(fold);
      }
      row.appendChild(button);
      return row;
    });

    const focusedFold = document.activeElement?.classList.contains('outline-fold');
    this.navigation.replaceChildren(...rows);
    this.filter.hidden = !rows.length;
    this.filterHeadings();
    if (focusedId) {
      const row = rows.find((item) => !item.hidden && item.lastElementChild.dataset.target === focusedId);
      const focused = row?.querySelector(focusedFold ? '.outline-fold' : '.outline-item');
      (focused ?? this.closeButton)?.focus({ preventScroll: true });
    }
    this.observeHeadings(Array.from(headings));
  }

  cleanup({ preservePinnedHeading = false, resetSections = false } = {}) {
    if (resetSections) this.collapsedHeadings.clear();
    if (this.activeHeadingFrame) {
      cancelAnimationFrame(this.activeHeadingFrame);
      this.activeHeadingFrame = null;
    }

    this.previewContainer?.removeEventListener('scroll', this.handlePreviewScroll);
    PREVIEW_SCROLL_INPUT_EVENTS.forEach((type) => {
      this.previewContainer?.removeEventListener(type, this.handlePreviewScrollInput);
    });
    this.headings = [];
    if (!preservePinnedHeading) {
      this.pinnedHeadingId = null;
      this.userScrolledSincePin = false;
    }
  }

  setActiveItem(id, { scrollIntoView = true, behavior = 'smooth' } = {}) {
    this.navigation?.querySelectorAll('.outline-item').forEach((item) => {
      const active = item.dataset.target === id;
      if (item.classList.contains('active') === active) return;
      item.classList.toggle('active', active);
      if (active) item.setAttribute('aria-current', 'location');
      else item.removeAttribute('aria-current');
    });

    if (scrollIntoView) {
      this.navigation?.querySelector('.outline-row:not([hidden]) .outline-item.active')?.scrollIntoView({
        behavior,
        block: 'nearest',
      });
    }
  }

  observeHeadings(headings) {
    this.cleanup({ preservePinnedHeading: true });

    if (!this.previewContainer || headings.length === 0) {
      return;
    }

    this.headings = headings;
    this.previewContainer.addEventListener('scroll', this.handlePreviewScroll, { passive: true });
    PREVIEW_SCROLL_INPUT_EVENTS.forEach((type) => {
      this.previewContainer.addEventListener(type, this.handlePreviewScrollInput, { passive: true });
    });

    const pinnedHeading = this.getPinnedHeading();
    if (pinnedHeading) {
      this.setActiveItem(pinnedHeading.id, {
        behavior: 'auto',
        scrollIntoView: true,
      });
      return;
    }

    this.updateActiveHeading();
  }

  scheduleActiveHeadingUpdate() {
    if (this.activeHeadingFrame) {
      return;
    }

    this.activeHeadingFrame = requestAnimationFrame(() => {
      this.activeHeadingFrame = null;
      this.updateActiveHeading();
    });
  }

  updateActiveHeading() {
    if (!this.previewContainer || this.headings.length === 0) {
      return;
    }

    const pinnedHeading = this.getPinnedHeading();
    if (pinnedHeading && (!this.userScrolledSincePin || this.shouldKeepPinnedHeadingActive(pinnedHeading))) {
      this.setActiveItem(pinnedHeading.id, {
        behavior: 'auto',
        scrollIntoView: true,
      });
      return;
    }

    this.pinnedHeadingId = null;
    this.userScrolledSincePin = false;
    const focusLine = this.previewContainer.scrollTop;
    let activeHeading = this.headings[0];

    for (const heading of this.headings) {
      const headingOffset = this.getHeadingScrollTop(heading);
      if (headingOffset > focusLine) {
        break;
      }

      activeHeading = heading;
    }

    this.setActiveItem(activeHeading.id, {
      behavior: 'auto',
      scrollIntoView: true,
    });
  }

  getHeadingScrollTop(heading) {
    if (!this.previewContainer) {
      return 0;
    }

    const previewRect = this.previewContainer.getBoundingClientRect();
    const headingRect = heading.getBoundingClientRect();
    return this.previewContainer.scrollTop + (headingRect.top - previewRect.top);
  }

  getPinnedHeading() {
    if (!this.pinnedHeadingId) {
      return null;
    }

    return this.headings.find((heading) => heading.id === this.pinnedHeadingId) ?? null;
  }

  shouldKeepPinnedHeadingActive(heading) {
    if (!this.previewContainer || !heading?.isConnected) {
      return false;
    }

    const headingTop = this.getHeadingScrollTop(heading) - this.previewContainer.scrollTop;
    const headingBottom = headingTop + heading.getBoundingClientRect().height;
    const activationWindow = this.previewContainer.clientHeight * 0.45;

    return headingBottom > -48 && headingTop < activationWindow;
  }

  notifyHeadingNavigation(target, headingId) {
    if (!target) {
      return;
    }

    const sourceLine = Number.parseInt(target.getAttribute('data-source-line') || '', 10);
    this.onNavigateToHeading?.({
      headingId,
      sourceLine: Number.isFinite(sourceLine) ? sourceLine : null,
    });
  }

  navigateToHeading(target, headingId, { behavior = 'auto' } = {}) {
    if (!target || !headingId) {
      return false;
    }

    this.pinnedHeadingId = headingId;
    this.userScrolledSincePin = false;
    this.notifyHeadingNavigation(target, headingId);
    this.scrollHeadingIntoView(target, { behavior });
    this.setActiveItem(headingId, { behavior });
    return true;
  }

  reanchorPinnedHeading() {
    if (this.userScrolledSincePin) {
      return false;
    }

    const pinnedHeading = this.getPinnedHeading();
    if (!pinnedHeading || !pinnedHeading.isConnected || !this.previewContainer) {
      return false;
    }

    this.scrollHeadingIntoView(pinnedHeading, { behavior: 'auto' });
    this.setActiveItem(pinnedHeading.id, {
      behavior: 'auto',
      scrollIntoView: true,
    });
    return true;
  }

  scrollHeadingIntoView(target, { behavior = 'smooth' } = {}) {
    if (!target || !this.previewContainer) {
      return;
    }

    revealDisclosureAncestors(target);
    const previewRect = this.previewContainer.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const nextScrollTop = this.previewContainer.scrollTop + (targetRect.top - previewRect.top);

    this.previewContainer.scrollTo({
      behavior,
      top: Math.max(nextScrollTop, 0),
    });
  }
}

import { revealDisclosureAncestors } from '../browser-utils.js';
import { captureReadingPosition } from './preview-panels.js';

const PREVIEW_SCROLL_INPUT_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'];

export class OutlineController {
  constructor({
    getEditorLine,
    mobileBreakpointQuery = window.matchMedia('(max-width: 768px)'),
    onNavigateToHeading,
    onWillOpen,
  } = {}) {
    this.outlineOpen = false;
    this.activeHeadingFrame = null;
    this.headings = [];
    this.itemsById = new Map();
    this.collapsedHeadings = new Set();
    this.pinnedHeadingId = null;
    this.userScrolledSincePin = false;
    this.getEditorLine = getEditorLine;
    this.onNavigateToHeading = onNavigateToHeading;
    this.onWillOpen = onWillOpen;
    this.panel = document.getElementById('outlinePanel');
    this.closeButton = document.getElementById('outlineClose');
    this.searchButton = document.getElementById('outlineSearch');
    this.foldAll = document.getElementById('outlineFoldAll');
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
      if (!this.outlineOpen || this.panel?.classList.contains('is-pinned')) {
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
    this.searchButton.addEventListener('click', () => {
      const hadQuery = this.filter.value.trim() !== '';
      this.setSearchOpen(this.filter.hidden);
      if (hadQuery) this.filterHeadings();
      if (!this.filter.hidden) this.filter.focus();
    });
    this.foldAll.addEventListener('click', () => {
      this.collapsedHeadings.clear();
      if (this.hasExpandedBranch) {
        for (const fold of this.navigation.querySelectorAll('.outline-fold')) {
          this.collapsedHeadings.add(fold.dataset.target);
        }
      }
      this.filterHeadings();
    });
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
    if (this.outlineOpen) (this.searchButton.hidden ? this.closeButton : this.searchButton).focus();
  }

  close() {
    this.setOpenState(false);
  }

  setOpenState(nextState) {
    if (nextState === this.outlineOpen) return;
    const restore = captureReadingPosition(this.previewContainer);
    this.outlineOpen = nextState;
    if (nextState) {
      this.onWillOpen?.();
    }

    this.panel?.classList.toggle('hidden', !this.outlineOpen);
    this.toggleButton?.classList.toggle('active', this.outlineOpen);
    this.panel?.setAttribute('aria-hidden', String(!this.outlineOpen));
    this.toggleButton?.setAttribute('aria-expanded', String(this.outlineOpen));

    restore?.();

    if (this.outlineOpen) {
      this.refresh();
      return;
    }

    this.setSearchOpen(false);
    this.navigation?.replaceChildren();
    this.itemsById.clear();
    this.cleanup({ preservePinnedHeading: this.pinnedHeadingId && this.getEditorLine?.() != null });
  }

  setSearchOpen(open) {
    this.filter.hidden = !open;
    this.searchButton.setAttribute('aria-expanded', String(open));
    if (!open) this.filter.value = '';
  }

  filterHeadings({ revealActive = true } = {}) {
    const query = this.filter.value.trim().toLowerCase();
    this.navigation.classList.toggle('is-filtering', Boolean(query));
    let hasBranches = false;
    let hasMatches = false;
    this.hasExpandedBranch = false;
    let collapsedLevel = 0;
    for (const row of this.navigation.children) {
      const item = row.querySelector('.outline-item');
      const level = Number(item.dataset.level);
      const fold = row.querySelector('.outline-fold');
      if (level <= collapsedLevel) collapsedLevel = 0;
      row.hidden = query ? !item.dataset.searchText.includes(query) : collapsedLevel > 0;
      if (fold) {
        const collapsed = this.collapsedHeadings.has(item.dataset.target);
        hasBranches = true;
        if (!row.hidden && !collapsed) this.hasExpandedBranch = true;
        fold.hidden = Boolean(query);
        fold.setAttribute('aria-expanded', String(!collapsed));
        if (!row.hidden && collapsed) collapsedLevel = level;
      }
      if (!row.hidden) hasMatches = true;
    }
    this.foldAll.hidden = !hasBranches || Boolean(query);
    this.foldAll.querySelector('path').setAttribute('d', this.hasExpandedBranch
      ? 'M7 4l5 5 5-5M7 20l5-5 5 5'
      : 'M7 9l5-5 5 5M7 15l5 5 5-5');
    this.foldAll.title = this.hasExpandedBranch ? 'Collapse all headings' : 'Expand all headings';
    this.foldAll.setAttribute('aria-label', this.foldAll.title);
    this.empty.hidden = hasMatches;
    if (!hasMatches) {
      this.empty.textContent = this.navigation.childElementCount ? 'No matching headings' : 'No headings found';
    }
    if (!query && revealActive) this.navigation.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }

  refresh() {
    if (!this.navigation) {
      return;
    }

    if (!this.outlineOpen) return;

    const previewContent = document.getElementById('previewContent');
    const headings = previewContent?.querySelectorAll('h1, h2, h3, h4, h5, h6') ?? [];

    const focusedId = this.navigation.contains(document.activeElement) ? document.activeElement.dataset.target : null;
    const titles = Array.from(headings, (heading) => heading.textContent.trim());
    const titleCounts = new Map();
    for (const title of titles) {
      titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
    }
    const ancestors = [];
    this.itemsById.clear();
    const rows = Array.from(headings, (heading, index) => {
      const title = titles[index];
      if (!heading.id) {
        heading.id = `heading-${index}-${title.toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 40)}`;
      }

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'outline-item';
      button.dataset.level = heading.tagName[1];
      button.dataset.target = heading.id;
      if (!this.itemsById.has(heading.id)) this.itemsById.set(heading.id, []);
      this.itemsById.get(heading.id).push(button);
      if (heading.dataset.sourceLine) button.dataset.sourceLine = heading.dataset.sourceLine;
      button.textContent = title;
      button.dataset.searchText = title.toLowerCase();
      button.addEventListener('click', () => {
        this.navigateToHeading(heading, heading.id, { behavior: 'auto' });

        if (this.mobileBreakpointQuery.matches) {
          this.close();
          this.toggleButton?.focus();
        }
      });
      const row = document.createElement('div');
      row.className = 'outline-row';
      const level = Number(button.dataset.level);
      while (ancestors.at(-1)?.level >= level) ancestors.pop();
      row.style.setProperty('--outline-depth', ancestors.length);
      if (titleCounts.get(title) > 1) {
        const context = document.createElement('span');
        context.className = 'outline-context';
        const location = heading.dataset.sourceLine ? `Line ${heading.dataset.sourceLine}` : `Heading ${index + 1}`;
        context.textContent = [ancestors.at(-1)?.title, location].filter(Boolean).join(' · ');
        button.appendChild(context);
      }
      ancestors.push({ level, title });
      const next = headings[index + 1];
      if (next && Number(next.tagName[1]) > level) {
        const fold = document.createElement('button');
        fold.type = 'button';
        fold.className = 'outline-fold';
        fold.dataset.target = heading.id;
        fold.setAttribute('aria-label', `Subheadings of ${title}`);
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
    this.searchButton.hidden = !rows.length;
    if (!rows.length) this.setSearchOpen(false);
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

  setActiveItem(id, { behavior = 'auto', forceReveal = false } = {}) {
    // A delayed preview layout update must not undo manual outline scrolling.
    if (!forceReveal && this.navigation?.querySelector('.outline-item.active')?.dataset.target === id) return;

    for (const item of this.navigation?.querySelectorAll('.outline-item.active') ?? []) {
      item.classList.remove('active');
      item.removeAttribute('aria-current');
    }
    const items = this.itemsById.get(id) ?? [];
    for (const item of items) {
      item.classList.add('active');
      item.setAttribute('aria-current', 'location');
    }
    items.find((item) => !item.parentElement.hidden)?.scrollIntoView({
      behavior,
      block: 'nearest',
    });
  }

  observeHeadings(headings) {
    this.cleanup({ preservePinnedHeading: true });

    if (!this.previewContainer || headings.length === 0) {
      return;
    }

    this.headings = headings;
    const host = headings[0].parentElement;
    this.flatHeadings = host?.dataset.previewRenderHost === 'true'
      && headings.every((heading) => heading.parentElement === host);
    this.previewContainer.addEventListener('scroll', this.handlePreviewScroll, { passive: true });
    PREVIEW_SCROLL_INPUT_EVENTS.forEach((type) => {
      this.previewContainer.addEventListener(type, this.handlePreviewScrollInput, { passive: true });
    });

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

    const editorLine = this.getEditorLine?.();
    const pinnedHeading = this.getPinnedHeading();
    if (pinnedHeading && this.shouldKeepPinnedHeadingActive(pinnedHeading, editorLine)) {
      this.setActiveItem(pinnedHeading.id);
      return;
    }

    this.pinnedHeadingId = null;
    this.userScrolledSincePin = false;
    // Only direct, unfolded Markdown headings are known to be in vertical order.
    // Measure live positions so reflow and delayed diagram hydration stay correct.
    if (editorLine == null && this.flatHeadings && !this.headings.some((heading) => heading.hidden)) {
      const top = this.previewContainer.getBoundingClientRect().top;
      let index = 0;
      let end = this.headings.length;
      while (index + 1 < end) {
        const middle = Math.floor((index + end) / 2);
        if (this.headings[middle].getBoundingClientRect().top <= top) index = middle;
        else end = middle;
      }
      this.setActiveItem(this.headings[index].id);
      return;
    }

    const focusLine = editorLine ?? this.previewContainer.scrollTop;
    let activeHeading = this.headings[0];

    for (const heading of this.headings) {
      const headingOffset = editorLine == null ? this.getHeadingScrollTop(heading) : Number(heading.dataset.sourceLine);
      if (headingOffset > focusLine) {
        break;
      }

      activeHeading = heading;
    }

    this.setActiveItem(activeHeading.id);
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

  shouldKeepPinnedHeadingActive(heading, editorLine) {
    if (editorLine != null) {
      const line = Number(heading.dataset.sourceLine);
      return line >= editorLine && line <= this.getEditorLine(1);
    }
    if (!this.userScrolledSincePin) return true;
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
    this.setActiveItem(headingId, { behavior, forceReveal: true });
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
    this.setActiveItem(pinnedHeading.id);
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

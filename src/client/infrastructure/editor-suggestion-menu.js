// Both editors keep focus on their own text while this list owns navigation.
const icons = {
  bullets: 'M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1',
  numbers: 'M10 6h11M10 12h11M10 18h11M3 5l2-1v5M3 9h4M3 15a2 2 0 1 1 3 1.7L3 20h4',
  tasks: 'M3 6l2 2 4-5M13 6h8M3 16l2 2 4-5M13 16h8',
  quote: 'M10 6H4v6h6v2q0 4-5 5M21 6h-6v6h6v2q0 4-5 5',
  code: 'M7 8l-5 4 5 4M17 8l5 4-5 4M14 5l-4 14',
  link: 'M9 14l6-6M10 7l2-2a5 5 0 0 1 7 7l-2 2M14 17l-2 2a5 5 0 0 1-7-7l2-2',
  flow: 'M8 3h8v5H8zM2 16h7v5H2zM15 16h7v5h-7zM12 8v4M5.5 16v-4h13v4',
  sequence: 'M2 3h6v4H2zM16 3h6v4h-6zM5 7v14M19 7v14M5 12h11l-2-2M19 17H8l2 2',
};

function element(tag, text, className) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (className) el.className = className;
  return el;
}

function commandIcon(icon) {
  const box = element('span', null, 'slash-icon');
  box.setAttribute('aria-hidden', 'true');
  if (!icons[icon]) {
    box.textContent = icon;
    return box;
  }
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', icons[icon]);
  svg.append(path);
  box.append(svg);
  return box;
}

function keyboardHints() {
  const footer = element('div', null, 'slash-hints');
  for (const [keys, label] of [['↑↓', 'Navigate'], ['↵', 'Insert'], ['Esc', 'Close']]) {
    const item = element('span');
    item.append(element('kbd', keys), label);
    footer.append(item);
  }
  return footer;
}

export class EditorSuggestionMenu {
  constructor(host, id, getAnchor) {
    this.host = host;
    this.id = id;
    this.getAnchor = getAnchor;
  }

  show(result, apply, label = 'Insert block') {
    this.close();
    if (!result?.options.length) return;
    const menu = this.menu = element('div', null, 'slash-menu');
    const header = element('div', null, 'slash-header');
    const title = element('strong', label);
    title.append(element('span', String(result.options.length)));
    header.append(title, element('span', 'Type to filter'));
    const list = this.list = element('ul');
    list.id = this.id;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', label);
    menu.append(header, list, keyboardHints());
    this.choose = (index) => {
      this.close();
      apply(result.options[index]);
    };
    result.options.forEach(({ label, description, icon, syntax, path }, index) => {
      const row = element('li');
      row.id = this.id + '-' + index;
      row.setAttribute('role', 'option');
      const copy = element('span', null, 'slash-copy');
      const detail = element('span', description);
      detail.id = row.id + '-detail';
      row.setAttribute('aria-label', label);
      if (path) row.title = path;
      row.setAttribute('aria-describedby', detail.id);
      copy.append(element('strong', label), detail);
      row.append(commandIcon(icon), copy);
      if (syntax) row.append(element('code', syntax));
      row.addEventListener('pointermove', (event) => {
        if (event.pointerType === 'mouse' && (event.movementX || event.movementY)) this.select(index);
      });
      row.addEventListener('click', () => this.choose(index));
      list.append(row);
    });
    menu.addEventListener('mousedown', (event) => event.preventDefault());
    this.host.setAttribute('aria-controls', this.id);
    document.body.append(menu);
    this.select(0);
    this.events = new AbortController();
    const { signal } = this.events;
    window.addEventListener('resize', this.schedulePosition, { signal });
    window.visualViewport?.addEventListener('resize', this.schedulePosition, { signal });
    window.visualViewport?.addEventListener('scroll', this.schedulePosition, { signal });
    document.addEventListener('scroll', (event) => {
      if (event.target.contains(this.host)) this.schedulePosition();
    }, { capture: true, signal });
    this.schedulePosition();
  }

  // CodeMirror cannot measure its caret during a transaction. Wait for layout
  // and use the trigger as the anchor so filtering doesn't shift the menu right.
  schedulePosition = () => {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => {
      const rect = this.getAnchor();
      if (!rect) return this.close();
      const viewport = window.visualViewport;
      const top = (viewport?.offsetTop ?? 0) + 8;
      const bottom = top + (viewport?.height ?? window.innerHeight) - 16;
      const pane = this.host.closest('.cm-scroller, .preview-container')?.getBoundingClientRect();
      if (rect.bottom < Math.max(top, pane?.top ?? top) || rect.top > Math.min(bottom, pane?.bottom ?? bottom)) {
        return this.close();
      }
      const above = rect.top - top - 5;
      const below = bottom - rect.bottom - 5;
      const menu = this.menu;
      menu.style.maxHeight = Math.max(0, above, below) + 'px';
      const height = menu.offsetHeight;
      const y = below >= height || below >= above ? rect.bottom + 5 : rect.top - height - 5;
      const left = (viewport?.offsetLeft ?? 0) + 8;
      const width = (viewport?.width ?? window.innerWidth) - 16;
      menu.style.top = Math.max(top, y) + 'px';
      menu.style.maxWidth = width + 'px';
      menu.style.left = Math.max(left, Math.min(rect.left, left + width - menu.offsetWidth)) + 'px';
      menu.style.visibility = 'visible';
    });
  };

  select(index, scroll = false) {
    const items = this.list.children;
    this.current = (index + items.length) % items.length;
    const active = items[this.current];
    if (active.getAttribute('aria-selected') === 'true') return;
    for (const item of items) item.setAttribute('aria-selected', String(item === active));
    this.host.setAttribute('aria-activedescendant', active.id);
    if (scroll) active.scrollIntoView({ block: 'nearest' });
  }

  keydown(event) {
    if (!this.menu || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return false;
    switch (event.key) {
      case 'ArrowUp': this.select(this.current - 1, true); break;
      case 'ArrowDown': this.select(this.current + 1, true); break;
      case 'Enter': case 'Tab': this.choose(this.current); break;
      case 'Escape': this.close(); break;
      default: return false;
    }
    return true;
  }

  close() {
    if (!this.menu) return;
    cancelAnimationFrame(this.frame);
    this.events.abort();
    this.menu.remove();
    this.menu = this.list = this.choose = null;
    this.host.removeAttribute('aria-controls');
    this.host.removeAttribute('aria-activedescendant');
  }
}

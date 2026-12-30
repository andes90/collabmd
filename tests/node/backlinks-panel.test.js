import test from 'node:test';
import assert from 'node:assert/strict';

import { BacklinksPanel } from '../../src/client/presentation/backlinks-panel.js';

class FakeClassList {
  constructor() {
    this.tokens = new Set();
  }

  add(...tokens) {
    tokens.forEach((token) => this.tokens.add(token));
  }

  contains(token) {
    return this.tokens.has(token);
  }

  remove(...tokens) {
    tokens.forEach((token) => this.tokens.delete(token));
  }

  set(value) {
    this.tokens = new Set(String(value || '').split(/\s+/).filter(Boolean));
  }

  toggle(token, force) {
    if (force === undefined) {
      if (this.tokens.has(token)) {
        this.tokens.delete(token);
        return false;
      }

      this.tokens.add(token);
      return true;
    }

    if (force) {
      this.tokens.add(token);
      return true;
    }

    this.tokens.delete(token);
    return false;
  }
}

class FakeFragment {
  constructor() {
    this.children = [];
    this.isFragment = true;
  }

  appendChild(child) {
    this.children.push(child);
    return child;
  }
}

class FakeElement {
  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.parentElement = null;
    this.listeners = new Map();
    this.attributes = new Map();
    this.classList = new FakeClassList();
    this._textContent = '';
    this._innerHTML = '';
    this.type = '';
  }

  set className(value) {
    this.classList.set(value);
  }

  get className() {
    return [...this.classList.tokens].join(' ');
  }

  set innerHTML(value) {
    this._innerHTML = String(value);
    this.children = [];
  }

  get innerHTML() {
    return this._innerHTML;
  }

  set textContent(value) {
    this._textContent = String(value);
    this.children = [];
  }

  get textContent() {
    if (this.children.length > 0) {
      return this.children.map((child) => child.textContent).join('');
    }

    return this._textContent;
  }

  appendChild(child) {
    if (child?.isFragment) {
      child.children.forEach((fragmentChild) => this.appendChild(fragmentChild));
      return child;
    }

    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  addEventListener(type, handler) {
    const handlers = this.listeners.get(type) ?? [];
    handlers.push(handler);
    this.listeners.set(type, handlers);
  }

  trigger(type, event = {}) {
    const handlers = this.listeners.get(type) ?? [];
    handlers.forEach((handler) => handler({
      currentTarget: this,
      preventDefault() {},
      stopPropagation() {},
      target: this,
      ...event,
    }));
  }

  click() {
    this.trigger('click');
  }

  contains(node) {
    let current = node;
    while (current) {
      if (current === this) {
        return true;
      }
      current = current.parentElement;
    }
    return false;
  }

  querySelector(selector) {
    const match = (element) => {
      if (selector.startsWith('.')) {
        return element.classList.contains(selector.slice(1));
      }

      const attrMatch = selector.match(/^\[([^=]+)="([^"]+)"\]$/);
      if (attrMatch) {
        return element.getAttribute(attrMatch[1]) === attrMatch[2];
      }

      return false;
    };

    const stack = [...this.children];
    while (stack.length > 0) {
      const current = stack.shift();
      if (match(current)) {
        return current;
      }
      stack.unshift(...current.children);
    }

    return null;
  }

  querySelectorAll(selector) {
    const matches = [];
    const stack = [...this.children];
    while (stack.length > 0) {
      const current = stack.shift();
      if (selector.startsWith('.') && current.classList.contains(selector.slice(1))) {
        matches.push(current);
      }
      stack.unshift(...current.children);
    }
    return matches;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  toggleAttribute(name, force) {
    if (force) {
      this.attributes.set(name, '');
      return true;
    }

    this.attributes.delete(name);
    return false;
  }
}

function createPanelStructure({ includeDockWrapper = false } = {}) {
  const root = includeDockWrapper ? new FakeElement('div') : new FakeElement('div');
  const panel = new FakeElement('div');
  panel.className = 'backlinks-panel';

  if (includeDockWrapper) {
    panel.setAttribute('data-backlinks-variant', 'dock');
    root.appendChild(panel);
  }

  const target = includeDockWrapper ? panel : root;
  const header = new FakeElement('div');
  header.className = 'backlinks-header';
  const toggle = new FakeElement('span');
  toggle.className = 'backlinks-toggle';
  const count = new FakeElement('span');
  count.className = 'backlinks-count';
  const body = new FakeElement('div');
  body.className = 'backlinks-body';
  const list = new FakeElement('div');
  list.className = 'backlinks-list';

  header.appendChild(toggle);
  header.appendChild(count);
  body.appendChild(list);
  target.appendChild(header);
  target.appendChild(body);

  return {
    body,
    count,
    header,
    list,
    panel: target,
    root,
    toggle,
  };
}

function installDocumentStub(t) {
  const listeners = new Map();
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;

  globalThis.document = {
    addEventListener(type, handler) {
      const handlers = listeners.get(type) ?? [];
      handlers.push(handler);
      listeners.set(type, handlers);
    },
    createDocumentFragment() {
      return new FakeFragment();
    },
    createElement(tagName) {
      return new FakeElement(tagName);
    },
  };
  globalThis.window = {
    __COLLABMD_CONFIG__: {},
    location: {
      origin: 'http://localhost',
    },
  };

  t.after(() => {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
  });

  return {
    documentRef: globalThis.document,
    dispatch(type, event = {}) {
      (listeners.get(type) ?? []).forEach((handler) => handler(event));
    },
  };
}

function createBacklinksPanel(t, responses, { mobileBreakpointQuery, onBeforeToggle, onFileSelect } = {}) {
  const documentHarness = installDocumentStub(t);

  const dock = createPanelStructure({ includeDockWrapper: true });
  const header = createPanelStructure();
  header.panel.setAttribute('data-backlinks-variant', 'header');
  const inline = createPanelStructure();
  const panel = new BacklinksPanel({
    documentRef: documentHarness.documentRef,
    headerPanelElement: header.root,
    inlinePanelElement: inline.root,
    loadBacklinks: async (filePath) => responses[filePath] ?? [],
    mobileBreakpointQuery,
    onBeforeToggle,
    onFileSelect,
    panelElement: dock.root,
  });

  return {
    dock,
    header,
    documentHarness,
    inline,
    panel,
  };
}

test('BacklinksPanel hides linked mentions when there is no current file or no backlinks', async (t) => {
  const { dock, inline, panel } = createBacklinksPanel(t, {
    'empty.md': [],
  });

  panel.clear();
  assert.equal(dock.root.classList.contains('hidden'), true);
  assert.equal(inline.root.classList.contains('hidden'), true);

  await panel.load('empty.md');

  assert.equal(dock.root.classList.contains('hidden'), true);
  assert.equal(inline.root.classList.contains('hidden'), true);
  assert.equal(dock.toggle.textContent, 'Linked Mentions');
  assert.equal(inline.toggle.textContent, 'Linked Mentions');
});

test('BacklinksPanel renders the mention count and collapses again when the file changes', async (t) => {
  let beforeToggleCalls = 0;
  const { dock, header, inline, panel } = createBacklinksPanel(t, {
    'projects/collabmd.md': [
      { file: 'README.md', contexts: ['- [[projects/collabmd]]'] },
      { file: 'daily/2026-03-05.md', contexts: ['- [ ] Review the [[projects/collabmd]] vault feature'] },
    ],
    'showcase.md': [
      { file: 'README.md', contexts: ['- [[showcase]]'] },
    ],
  }, {
    onBeforeToggle: () => {
      beforeToggleCalls += 1;
    },
  });

  await panel.load('projects/collabmd.md');

  assert.equal(dock.root.classList.contains('hidden'), false);
  assert.equal(header.root.classList.contains('hidden'), true);
  assert.equal(inline.root.classList.contains('hidden'), false);
  assert.equal(dock.toggle.textContent, 'Linked Mentions');
  assert.equal(inline.toggle.textContent, 'Linked Mentions');
  assert.equal(dock.count.textContent, '2');
  assert.equal(inline.count.textContent, '2');
  assert.equal(dock.list.children.length, 0);
  assert.equal(inline.list.children.length, 0);
  assert.equal(dock.body.getAttribute('inert'), '');
  assert.deepEqual(panel.relatedFiles('projects/collabmd.md'), ['README.md', 'daily/2026-03-05.md']);

  dock.header.click();
  assert.equal(dock.list.querySelectorAll('.backlink-item').length, 2);
  assert.equal(inline.list.querySelectorAll('.backlink-item').length, 2);
  assert.equal(dock.body.getAttribute('inert'), null);
  assert.equal(beforeToggleCalls, 1);
  assert.equal(dock.panel.classList.contains('expanded'), true);
  assert.equal(inline.panel.classList.contains('expanded'), true);

  const loading = panel.load('showcase.md');
  assert.equal(dock.list.children.length, 0);
  assert.equal(inline.list.children.length, 0);
  await loading;
  assert.equal(dock.list.children.length, 0);

  assert.equal(dock.panel.classList.contains('expanded'), false);
  assert.equal(header.panel.classList.contains('expanded'), false);
  assert.equal(inline.panel.classList.contains('expanded'), false);
  assert.equal(dock.toggle.textContent, 'Linked Mention');
  assert.equal(inline.toggle.textContent, 'Linked Mention');
});

test('BacklinksPanel switches to the header popover variant when requested', async (t) => {
  const { dock, header, inline, panel } = createBacklinksPanel(t, {
    'diagrams/sketch.excalidraw': [
      { file: 'README.md', contexts: ['![[diagrams/sketch.excalidraw]]'] },
    ],
  });

  panel.setDisplayMode('header');
  await panel.load('diagrams/sketch.excalidraw');

  assert.equal(dock.root.classList.contains('hidden'), true);
  assert.equal(header.root.classList.contains('hidden'), false);
  assert.equal(inline.root.classList.contains('hidden'), false);

  header.header.click();
  assert.equal(header.panel.classList.contains('expanded'), true);
  assert.equal(dock.panel.classList.contains('expanded'), false);
});

test('BacklinksPanel closes on escape, outside tap, and item selection', async (t) => {
  const selectedFiles = [];
  const { dock, documentHarness, panel } = createBacklinksPanel(t, {
    'projects/collabmd.md': [
      { file: 'README.md', contexts: ['- [[projects/collabmd]]'] },
    ],
  }, {
    onFileSelect(filePath) {
      selectedFiles.push(filePath);
    },
  });

  await panel.load('projects/collabmd.md');

  dock.header.click();
  assert.equal(dock.panel.classList.contains('expanded'), true);

  documentHarness.dispatch('keydown', { key: 'Escape', preventDefault() {} });
  assert.equal(dock.panel.classList.contains('expanded'), false);

  dock.header.click();
  const outsideTarget = new FakeElement('div');
  documentHarness.dispatch('pointerdown', {
    button: 0,
    clientX: 40,
    clientY: 24,
    pointerId: 1,
    pointerType: 'touch',
    target: outsideTarget,
  });
  documentHarness.dispatch('pointerup', {
    button: 0,
    clientX: 40,
    clientY: 24,
    pointerId: 1,
    pointerType: 'touch',
    target: outsideTarget,
  });
  assert.equal(dock.panel.classList.contains('expanded'), false);

  dock.header.click();
  const item = dock.list.querySelector('.backlink-item');
  item.click();

  assert.deepEqual(selectedFiles, ['README.md']);
  assert.equal(dock.panel.classList.contains('expanded'), false);
});

test('BacklinksPanel strips supported vault extensions from backlink item labels', async (t) => {
  const { dock, panel } = createBacklinksPanel(t, {
    'diagrams/flow.mmd': [
      { file: 'boards/tasks.base', contexts: ['![[diagrams/flow.mmd]]'] },
      { file: 'docs/architecture.drawio', contexts: ['![[diagrams/flow.mmd]]'] },
    ],
  });

  await panel.load('diagrams/flow.mmd');
  dock.header.click();

  const names = dock.list.querySelectorAll('.backlink-item')
    .map((item) => item.querySelector('.backlink-file-name')?.innerHTML ?? '');
  assert.equal(names[0].includes('tasks.base'), false);
  assert.equal(names[0].includes('tasks'), true);
  assert.equal(names[1].includes('architecture.drawio'), false);
  assert.equal(names[1].includes('architecture'), true);
});

test('BacklinksPanel builds each visible list once until the mentions change', async (t) => {
  const files = [];
  const responses = { 'doc.md': [{ file: 'first.md', contexts: ['Link'] }] };
  let resize;
  const mobileBreakpointQuery = {
    matches: false,
    addEventListener(type, handler) {
      if (type === 'change') resize = handler;
    },
  };
  const { dock, header, inline, panel } = createBacklinksPanel(t, responses, {
    mobileBreakpointQuery,
    onFileSelect: (file) => files.push(file),
  });

  await panel.load('doc.md');
  dock.header.click();
  const first = dock.list.children[0];
  assert.ok(first);
  assert.equal(inline.list.children.length, 0);
  panel.close();
  dock.header.click();
  assert.equal(dock.list.children[0], first);

  mobileBreakpointQuery.matches = true;
  resize();
  assert.equal(inline.list.children.length, 1);
  responses['doc.md'] = [{ file: 'second.md', contexts: ['Updated'] }];
  await panel.load('doc.md');
  assert.equal(dock.list.children.length, 0);
  assert.equal(inline.list.children[0].textContent, 'Updated');
  inline.list.children[0].click();
  assert.deepEqual(files, ['second.md']);

  mobileBreakpointQuery.matches = false;
  resize();
  panel.setDisplayMode('header');
  assert.equal(header.list.children.length, 0);
  header.header.click();
  assert.equal(header.list.children[0].textContent, 'Updated');
  assert.equal(dock.list.children.length, 0);
});

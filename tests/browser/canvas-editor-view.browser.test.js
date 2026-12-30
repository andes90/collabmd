import { afterEach, expect, it, vi } from 'vitest';
import { CanvasEditorView } from '../../src/client/presentation/canvas-editor-view.js';

afterEach(() => document.body.replaceChildren());

it('keeps canvas wheel gestures moving across cards and hands off content scrolling at its edges', () => {
  const root = document.createElement('div');
  document.body.append(root);
  const view = new CanvasEditorView({ root, actions: { presence: vi.fn() } });
  const content = document.createElement('div');
  content.className = 'canvas-card-content';
  Object.assign(content.style, { width: '120px', height: '80px', overflow: 'auto' });
  const child = document.createElement('div');
  child.textContent = 'Short content';
  content.append(child);
  view.world.append(content);
  let timestamp = 1000;
  const wheel = (target, options = {}, gap = 16) => {
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 20, ...options });
    timestamp += gap;
    Object.defineProperty(event, 'timeStamp', { value: timestamp });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };

  try {
    const initial = { ...view.viewport };
    expect(wheel(child)).toBe(true);
    expect(view.viewport.y).toBe(initial.y - 20);
    Object.assign(child.style, { width: '600px', height: '600px' });
    expect(wheel(child)).toBe(true);
    expect(view.viewport.y).toBe(initial.y - 40);
    expect(content.scrollTop).toBe(0);

    // A fresh gesture inside overflowing content belongs to the native scroller.
    expect(wheel(child, {}, 1000)).toBe(false);
    expect(view.viewport.y).toBe(initial.y - 40);
    content.scrollTop = content.scrollHeight;
    expect(wheel(child)).toBe(true);
    expect(view.viewport.y).toBe(initial.y - 60);
    expect(wheel(child, { deltaY: -20 }, 1000)).toBe(false);
    content.scrollTop = 0;
    expect(wheel(child, { deltaY: -20 })).toBe(true);
    expect(view.viewport.y).toBe(initial.y - 40);

    expect(wheel(child, { shiftKey: true }, 1000)).toBe(false);
    content.scrollLeft = content.scrollWidth;
    expect(wheel(child, { shiftKey: true })).toBe(true);
    expect(view.viewport.x).toBe(initial.x - 20);
    expect(wheel(child, { deltaX: -20, deltaY: 0 }, 1000)).toBe(false);
    content.scrollLeft = 0;
    expect(wheel(child, { deltaX: -20, deltaY: 0 })).toBe(true);
    expect(view.viewport.x).toBe(initial.x);

    const nested = document.createElement('div');
    Object.assign(nested.style, { width: '60px', height: '40px', overflow: 'auto', overscrollBehavior: 'contain' });
    const nestedContent = document.createElement('div');
    nestedContent.style.height = '200px';
    nested.append(nestedContent);
    child.append(nested);
    expect(wheel(nestedContent, {}, 1000)).toBe(false);
    nested.scrollTop = nested.scrollHeight;
    expect(wheel(nestedContent)).toBe(true);

    // Clicking into content releases the preceding pan immediately.
    root.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(wheel(child)).toBe(false);
    expect(wheel(child, { ctrlKey: true, deltaY: -20 })).toBe(true);
    expect(view.viewport.zoom).toBeGreaterThan(initial.zoom);
    const zoom = view.viewport.zoom;
    child.addEventListener('wheel', (event) => event.preventDefault(), { once: true });
    wheel(child, { ctrlKey: true, deltaY: -20 });
    expect(view.viewport.zoom).toBe(zoom);
  } finally {
    view.destroy();
  }
});

it('rejects an old heading choice after a collaborator changes the referenced file', async () => {
  const root = document.createElement('div');
  document.body.append(root);
  let node = { id: 'note', type: 'file', file: 'first.md' };
  const context = {
    root, canEdit: true,
    getNode: () => node,
    readFile: async () => ({ content: '# First section' }),
    actions: { updateNode: vi.fn() },
  };
  CanvasEditorView.prototype.openHeadingPicker.call(context, node.id);
  await vi.waitFor(() => expect(root.querySelectorAll('[role="option"]')).toHaveLength(2));
  node = { ...node, file: 'second.md' };
  root.querySelectorAll('[role="option"]')[1].click();
  expect(context.actions.updateNode).not.toHaveBeenCalled();
  expect(root.querySelector('[role="status"]').textContent).toContain('no longer available');
  context.picker.close();
});

it('updates moved cards and connected edges without rebuilding the rest of the board', () => {
  const root = document.createElement('div');
  document.body.append(root);
  const view = new CanvasEditorView({ root, actions: { presence: vi.fn() } });
  const nodes = ['a', 'b', 'c'].map((id, i) => ({
    id, type: 'link', url: 'https://example.org/' + id, x: i * 300, y: 0, width: 200, height: 100,
  }));
  const edges = [
    { id: 'first', fromNode: 'a', toNode: 'b' },
    { id: 'second', fromNode: 'b', toNode: 'c' },
  ];
  const update = (canEdit = true) => view.update({ document: structuredClone({ nodes, edges }), canEdit, synced: true });
  const drawn = () => [...view.edges.querySelectorAll('[data-edge-id]')];
  try {
    update();
    const [first, second] = drawn();
    const originalPath = first.querySelector('path').getAttribute('d');
    const untouched = view.nodes.get('c').title.firstChild;
    view.select('a');
    nodes[0].width += 30;
    nodes[0].x += 10;
    update();
    expect(drawn()[0].querySelector('path').getAttribute('d')).not.toBe(originalPath);
    expect(drawn()[1]).toBe(second);
    expect(view.nodes.get('c').title.firstChild).toBe(untouched);
    expect(view.nodes.get('a').card.classList.contains('is-selected')).toBe(true);

    second.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    edges[1].label = 'Next';
    edges[1].fromEnd = 'arrow';
    nodes[2].url = 'https://example.org/new';
    update(false);
    expect(view.nodes.get('c').resize.disabled).toBe(true);
    expect(view.nodes.get('c').content.querySelector('a').href).toBe(nodes[2].url);
    expect(drawn()[1].classList.contains('is-selected')).toBe(true);
    expect(drawn()[1].querySelector('text').textContent).toBe('Next');
    expect(drawn()[1].querySelector('path').hasAttribute('marker-start')).toBe(true);

    edges.reverse();
    nodes.reverse();
    update();
    expect(drawn().map((group) => group.dataset.edgeId)).toEqual(['second', 'first']);
    expect(view.nodes.get('c').card.style.zIndex).toBe('1');
    edges[1].toNode = 'c';
    update();
    const reordered = drawn();
    update();
    expect(drawn()[1]).toBe(reordered[1]);
    reordered[1].dispatchEvent(new MouseEvent('click'));
    expect(view.selectedEdge).toBe('first');
    reordered[0].dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }));
    expect(view.selectedEdge).toBe('second');
    edges.shift();
    update();
    expect(drawn().map((group) => group.dataset.edgeId)).toEqual(['first']);
    expect(view.selectedEdge).toBeNull();
  } finally {
    view.destroy();
  }
});

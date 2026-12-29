import { StyleModule } from 'style-mod';

import { FenceHighlighter, fenceStyle } from '../domain/highlight-runtime.js';

const FENCES = 'pre > code[class^="language-"]';

export class PreviewCodeHighlighting {
  highlighter = new FenceHighlighter();

  refresh(host, theme) {
    this.theme = theme;
    this.destroy();
    const blocks = host.querySelectorAll(FENCES);
    if (!blocks.length) return;
    StyleModule.mount(host.ownerDocument, fenceStyle(theme).module);
    this.observer = new IntersectionObserver((entries, observer) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting || observer !== this.observer) continue;
        observer.unobserve(target);
        this.render(target, observer);
      }
    }, { rootMargin: '300px' });
    for (const code of blocks) this.observer.observe(code);
  }

  observe(code) {
    // The user may have opened a fence before its grammar finished loading.
    if (code?.className.startsWith('language-') && !code.firstElementChild) this.observer?.observe(code);
  }

  // Exports render in a detached container and include offscreen fences.
  async highlightAll(host, theme) {
    this.theme = theme;
    const blocks = host.querySelectorAll(FENCES);
    if (!blocks.length) return;
    StyleModule.mount(host.ownerDocument, fenceStyle(theme).module);
    await Promise.all(Array.from(blocks, (code) => this.render(code)));
    return fenceStyle(theme).module.getRules();
  }

  async render(code, observer) {
    if (code.querySelector('.cm-editor')) return;
    const source = code.textContent;
    try {
      const html = await this.highlighter.highlight(source, code.className.slice('language-'.length), this.theme);
      if (html === null) return;
      // Editing, re-rendering or changing theme can supersede an in-flight import.
      if (observer && (observer !== this.observer || !code.isConnected || code.querySelector('.cm-editor') || code.textContent !== source)) return;
      code.innerHTML = html;
    } catch {
      // A missing or failed grammar leaves the original escaped code intact.
    }
  }

  destroy() {
    this.observer?.disconnect();
    this.observer = null;
  }
}

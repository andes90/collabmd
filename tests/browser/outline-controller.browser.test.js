import { expect, it, onTestFinished } from 'vitest';

import { OutlineController } from '../../src/client/presentation/outline-controller.js';

function openOutline() {
  const root = document.createElement('div');
  root.innerHTML = `
    <button id="outlineSearch"></button>
    <button id="outlineFoldAll"><svg><path></path></svg></button>
    <input id="outlineFilter">
    <div id="outlineEmpty"></div>
    <nav id="outlineNav"></nav>
    <div id="previewContainer">
      <div id="previewContent"><div data-preview-render-host="true"></div></div>
    </div>`;
  const host = root.querySelector('[data-preview-render-host]');
  host.innerHTML = Array.from({ length: 128 }, (_, i) =>
    `<h2 id="topic-${i}" data-source-line="${i + 1}">Topic ${i}</h2>`).join('');
  document.body.append(root);
  const outline = new OutlineController();
  onTestFinished(() => {
    outline.close();
    root.remove();
  });
  outline.setOpenState(true);
  const active = () => Array.from(outline.navigation.querySelectorAll('.active[aria-current="location"]'),
    (item) => item.dataset.target);
  return { active, host, outline };
}

it('tracks live heading positions without measuring the entire preceding document', () => {
  const { active, outline } = openOutline();
  let reads = 0;
  let shift = 0;
  outline.previewContainer.getBoundingClientRect = () => ({ top: 1200 });
  outline.headings.forEach((heading, i) => {
    heading.getBoundingClientRect = () => {
      reads += 1;
      return { top: i * 10 + shift };
    };
  });
  outline.updateActiveHeading();
  expect(active()).toEqual(['topic-120']);
  expect(reads).toBeLessThanOrEqual(8);
  shift = 41;
  outline.updateActiveHeading();
  expect(active()).toEqual(['topic-115']);
});

it('keeps document order for folded sections, nested headings and editor lines after refresh', () => {
  const { active, host, outline } = openOutline();
  outline.previewContainer.getBoundingClientRect = () => ({ top: 60 });
  outline.headings.forEach((heading, i) => {
    heading.getBoundingClientRect = () => ({ top: heading.hidden ? 0 : i * 10 });
  });
  outline.headings[64].hidden = true;
  outline.updateActiveHeading();
  expect(active()).toEqual(['topic-6']);

  host.innerHTML = '<h2 id="intro">Intro</h2><h2 id="next">Next</h2><details><summary>More</summary><h3 id="nested">Nested</h3></details><h2 id="last">Last</h2>';
  host.querySelector('#intro').getBoundingClientRect = () => ({ top: 0 });
  host.querySelector('#next').getBoundingClientRect = () => ({ top: 100 });
  host.querySelector('#last').getBoundingClientRect = () => ({ top: 200 });
  outline.refresh();
  expect(active()).toEqual(['intro']);
  outline.headings.forEach((heading, i) => { heading.dataset.sourceLine = String(i + 1); });
  outline.getEditorLine = () => 3;
  outline.updateActiveHeading();
  expect(active()).toEqual(['nested']);
});

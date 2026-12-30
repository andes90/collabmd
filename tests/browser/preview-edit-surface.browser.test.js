import { Text } from '@codemirror/state';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { expect, it } from 'vitest';

import { previewExtensions, readPreview } from '../../src/client/infrastructure/preview-edit-surface.js';

const schema = getSchema([StarterKit, ...previewExtensions({ rows: [] })]);

it('reads each anchor label once when opening a link-heavy paragraph', () => {
  const labels = Array.from({ length: 100 }, (_, i) => `Note ${i}`);
  const host = document.createElement('div');
  const paragraph = document.createElement('p');
  paragraph.dataset.sourceLine = '1';
  paragraph.dataset.sourceLineEnd = '1';
  host.append(paragraph);
  let reads = 0;
  const anchors = labels.map((label) => {
    const anchor = document.createElement('a');
    anchor.dataset.wikiTarget = label;
    anchor.textContent = label;
    Object.defineProperty(anchor, 'textContent', {
      get() {
        reads++;
        return label;
      },
    });
    paragraph.append(anchor);
    return anchor;
  });

  const raw = labels.map((label) => `[[${label}]]`);
  const { links } = readPreview(host, Text.of([raw.join('')]), schema);
  expect(links.size).toBe(labels.length);
  raw.forEach((key, i) => expect(links.get(key)).toBe(anchors[i]));
  expect(reads).toBeLessThanOrEqual(labels.length);
});

it('keeps the first matching wiki target or href when labels repeat', () => {
  const host = document.createElement('div');
  host.innerHTML = '<p data-source-line="1" data-source-line-end="1">'
    + '<a href="/a">More</a> <a data-wiki-target="Guide">More</a> '
    + '<a href="/b">More</a> <a href="/a">More</a> <a data-wiki-target="Guide">More</a></p>';
  const doc = Text.of(['[More](/a) [[Guide#Intro|More]] [More](/b) [More](/a) [[Guide|More]]']);
  const { links } = readPreview(host, doc, schema);
  const [first, wiki, second] = host.querySelectorAll('a');
  expect(links.get('[More](/a)')).toBe(first);
  expect(links.get('[More](/b)')).toBe(second);
  expect(links.get('[[Guide#Intro|More]]')).toBe(wiki);
  expect(links.get('[[Guide|More]]')).toBe(wiki);
});

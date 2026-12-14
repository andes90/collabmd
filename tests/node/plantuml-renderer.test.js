import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';

import { encodePlantUmlText, PlantUmlRenderer } from '../../src/server/infrastructure/plantuml/plantuml-renderer.js';

const PLANTUML_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_';

// Decodes PlantUML's server URL text encoding: 6-bit digits in PlantUML's
// alphabet, packed into bytes, then raw-inflated.
function decodePlantUmlText(encoded) {
  const bytes = [];
  for (let index = 0; index < encoded.length; index += 4) {
    const value = [...encoded.slice(index, index + 4)].reduce((total, character) => {
      const digit = PLANTUML_ALPHABET.indexOf(character);
      assert.notEqual(digit, -1, `unexpected character ${character}`);
      return (total << 6) | digit;
    }, 0);
    bytes.push((value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff);
  }
  return inflateRawSync(Buffer.from(bytes)).toString('utf-8');
}

test('PlantUML source decoder reads a known server URL encoding', () => {
  assert.equal(
    decodePlantUmlText('SoWkIImgAStDuNBCoKnELT2rKt3AJx9IyCZaSaZDIodDpG40'),
    '@startuml\nAlice -> Bob: Hi\n@enduml',
  );
});

// Compressed bytes depend on the zlib build (bundled vs. system), so compare
// the decoded source rather than the exact encoded string.
test('PlantUML source round-trips through the server URL encoding', () => {
  for (const source of ['@startuml\nAlice -> Bob: Hi\n@enduml', '', 'ünïcödé → ✓\n'.repeat(20)]) {
    const encoded = encodePlantUmlText(source);
    assert.match(encoded, /^[0-9A-Za-z_-]*$/u);
    assert.equal(encoded.length % 4, 0);
    assert.equal(decodePlantUmlText(encoded), source);
  }
});

test('PlantUmlRenderer accepts SVG payloads prefixed with PlantUML processing instructions', async () => {
  const renderer = new PlantUmlRenderer({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => '<?plantuml 1.2026.3beta3?><svg xmlns="http://www.w3.org/2000/svg"><text>ok</text></svg>',
    }),
    serverUrl: 'https://example.test/plantuml',
  });

  const svg = await renderer.renderSvg('@startuml\nAlice -> Bob: Hi\n@enduml\n');

  assert.equal(svg, '<svg xmlns="http://www.w3.org/2000/svg"><text>ok</text></svg>');
});

test('PlantUmlRenderer rejects non-SVG upstream payloads', async () => {
  const renderer = new PlantUmlRenderer({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => 'not-an-svg-response',
    }),
    serverUrl: 'https://example.test/plantuml',
  });

  await assert.rejects(
    () => renderer.renderSvg('@startuml\nAlice -> Bob: Hi\n@enduml\n'),
    /invalid SVG payload/i,
  );
});

test('PlantUmlRenderer serves repeated sources from the cache', async () => {
  let fetchCalls = 0;
  const renderer = new PlantUmlRenderer({
    fetchImpl: async () => {
      fetchCalls += 1;
      return {
        ok: true,
        status: 200,
        text: async () => '<svg xmlns="http://www.w3.org/2000/svg"><text>ok</text></svg>',
      };
    },
    serverUrl: 'https://example.test/plantuml',
  });

  const source = '@startuml\nAlice -> Bob: Hi\n@enduml\n';
  const first = await renderer.renderSvg(source);
  const second = await renderer.renderSvg(source);

  assert.equal(first, '<svg xmlns="http://www.w3.org/2000/svg"><text>ok</text></svg>');
  assert.equal(second, first);
  assert.equal(fetchCalls, 1);
});

test('PlantUmlRenderer coalesces concurrent renders of the same source', async () => {
  let fetchCalls = 0;
  let releaseFetch = null;
  const fetchStarted = new Promise((resolve) => {
    releaseFetch = resolve;
  });
  const renderer = new PlantUmlRenderer({
    fetchImpl: async () => {
      fetchCalls += 1;
      await fetchStarted;
      return {
        ok: true,
        status: 200,
        text: async () => '<svg xmlns="http://www.w3.org/2000/svg"><text>ok</text></svg>',
      };
    },
    serverUrl: 'https://example.test/plantuml',
  });

  const source = '@startuml\nAlice -> Bob: Hi\n@enduml\n';
  const pending = [renderer.renderSvg(source), renderer.renderSvg(source)];
  releaseFetch();
  const [first, second] = await Promise.all(pending);

  assert.equal(first, second);
  assert.equal(fetchCalls, 1);
});

test('PlantUmlRenderer does not cache upstream failures', async () => {
  let fetchCalls = 0;
  const renderer = new PlantUmlRenderer({
    fetchImpl: async () => {
      fetchCalls += 1;
      if (fetchCalls === 1) {
        return { ok: false, status: 500, text: async () => 'boom' };
      }
      return {
        ok: true,
        status: 200,
        text: async () => '<svg xmlns="http://www.w3.org/2000/svg"><text>ok</text></svg>',
      };
    },
    serverUrl: 'https://example.test/plantuml',
  });

  const source = '@startuml\nAlice -> Bob: Hi\n@enduml\n';
  await assert.rejects(() => renderer.renderSvg(source), /boom/);
  const svg = await renderer.renderSvg(source);

  assert.equal(svg, '<svg xmlns="http://www.w3.org/2000/svg"><text>ok</text></svg>');
  assert.equal(fetchCalls, 2);
});

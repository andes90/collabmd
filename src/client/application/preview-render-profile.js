import { LARGE_DOCUMENT_CHAR_THRESHOLD } from '../domain/document-size.js';

export { LARGE_DOCUMENT_CHAR_THRESHOLD };
export const LARGE_DOCUMENT_MERMAID_THRESHOLD = 20;
export const LARGE_DOCUMENT_EXCALIDRAW_THRESHOLD = 8;
export const LARGE_DOCUMENT_DRAWIO_THRESHOLD = 8;
export const LARGE_DOCUMENT_PLANTUML_THRESHOLD = 12;
export const DIAGRAM_RENDER_DEBOUNCE_MS = 120;
export const DEFAULT_RENDER_DEBOUNCE_MS = 90;

function countMatches(source, pattern) {
  return source.match(pattern)?.length ?? 0;
}

export function analyzeMarkdownComplexity(markdownText = '') {
  const source = String(markdownText);
  const mermaidEmbeds = countMatches(source, /!\[\[[^\]]+\.(?:mmd|mermaid)(?:\|[^\]]+)?\]\]/gi);
  const plantUmlFences = countMatches(source, /(^|\n)```(?:plantuml|puml)\b/gi);
  const plantUmlEmbeds = countMatches(source, /!\[\[[^\]]+\.(?:puml|plantuml)(?:\|[^\]]+)?\]\]/gi);

  return {
    chars: source.length,
    drawioEmbeds: countMatches(source, /!\[\[[^\]]+\.drawio(?:\|[^\]]+)?\]\]/gi),
    excalidrawEmbeds: countMatches(source, /!\[\[[^\]]+\.excalidraw(?:\|[^\]]+)?\]\]/gi),
    mermaidBlocks: countMatches(source, /(^|\n)```mermaid\b/gi) + mermaidEmbeds,
    plantumlBlocks: plantUmlFences + plantUmlEmbeds,
  };
}

export function isLargeDocumentStats(stats) {
  return Boolean(
    stats
    && (
      stats.chars >= LARGE_DOCUMENT_CHAR_THRESHOLD
      || stats.mermaidBlocks >= LARGE_DOCUMENT_MERMAID_THRESHOLD
      || stats.drawioEmbeds >= LARGE_DOCUMENT_DRAWIO_THRESHOLD
      || stats.excalidrawEmbeds >= LARGE_DOCUMENT_EXCALIDRAW_THRESHOLD
      || stats.plantumlBlocks >= LARGE_DOCUMENT_PLANTUML_THRESHOLD
    )
  );
}

export function isLargeMarkdownDocument(markdownText) {
  return markdownText.length >= LARGE_DOCUMENT_CHAR_THRESHOLD
    || isLargeDocumentStats(analyzeMarkdownComplexity(markdownText));
}

export function getRenderProfile(markdownText = '', { initialRender = false } = {}) {
  if (String(markdownText).length >= LARGE_DOCUMENT_CHAR_THRESHOLD) {
    return {
      debounceMs: initialRender ? 0 : 500,
      deferUntilIdle: true,
    };
  }

  // Only edits need coalescing. Let the first preview start on the next frame.
  if (initialRender) return { debounceMs: 0, deferUntilIdle: false };

  const stats = analyzeMarkdownComplexity(markdownText);
  // A short note can still carry dozens of expensive diagram views.
  if (isLargeDocumentStats(stats)) return { debounceMs: 300, deferUntilIdle: false };

  if (stats.mermaidBlocks > 0 || stats.plantumlBlocks > 0) {
    return {
      debounceMs: DIAGRAM_RENDER_DEBOUNCE_MS,
      deferUntilIdle: false,
    };
  }

  if (stats.drawioEmbeds > 0 || stats.excalidrawEmbeds > 0) {
    return {
      debounceMs: 0,
      deferUntilIdle: false,
    };
  }

  return {
    debounceMs: DEFAULT_RENDER_DEBOUNCE_MS,
    deferUntilIdle: false,
  };
}

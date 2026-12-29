// Keep autocomplete, the live editor and the Markdown renderer on the same syntax.
export const wikiEmbedPattern = /!\[\[([^\]|#\n]+\.(?:base|excalidraw|drawio|mmd|mermaid|puml|plantuml|png|jpe?g|webp|gif|svg))(?:#([^\]|\n]+))?(?:\|([^\]\n]+))?\]\]/iu;

export function matchWikiEmbed(text) {
  const match = wikiEmbedPattern.exec(text);
  return match?.[0] === text ? match : null;
}

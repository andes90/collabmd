import { isImageAttachmentFilePath } from '../../domain/file-kind.js';
import { resolveVaultRelativePath } from '../../domain/vault-paths.js';
import { normalizePreviewTypography } from '../domain/preview-typography.js';
import { escapeHtml } from '../domain/vault-utils.js';

function createMermaidEmbedShell({ embedKey, label, target }) {
  return `<span class="mermaid-shell diagram-preview-shell" data-mermaid-key="${escapeHtml(embedKey)}" data-mermaid-target="${escapeHtml(target)}" data-mermaid-label="${escapeHtml(label)}"><span class="mermaid-placeholder-card diagram-preview-placeholder-card"><span class="mermaid-placeholder-copy diagram-preview-placeholder-copy"><strong>${escapeHtml(label)}</strong><span>Loads when visible</span></span><button type="button" class="mermaid-placeholder-btn diagram-preview-placeholder-btn" data-mermaid-key="${escapeHtml(embedKey)}">Render</button></span><span class="mermaid-source" hidden></span></span>`;
}

function createPlantUmlEmbedShell({ embedKey, label, target }) {
  return `<span class="plantuml-shell diagram-preview-shell" data-plantuml-key="${escapeHtml(embedKey)}" data-plantuml-target="${escapeHtml(target)}" data-plantuml-label="${escapeHtml(label)}"><span class="plantuml-placeholder-card diagram-preview-placeholder-card"><span class="plantuml-placeholder-copy diagram-preview-placeholder-copy"><strong>${escapeHtml(label)}</strong><span>Renders server-side when visible</span></span><button type="button" class="plantuml-placeholder-btn diagram-preview-placeholder-btn" data-plantuml-key="${escapeHtml(embedKey)}">Render</button></span><span class="plantuml-source" hidden></span></span>`;
}

function createExcalidrawPlaceholder({ embedKey, label, target }) {
  return `<span class="excalidraw-embed-placeholder diagram-preview-shell" data-embed-key="${escapeHtml(embedKey)}" data-embed-target="${escapeHtml(target)}" data-embed-label="${escapeHtml(label)}"><span class="excalidraw-embed-placeholder-card diagram-preview-placeholder-card"><span class="excalidraw-embed-placeholder-copy diagram-preview-placeholder-copy"><strong>${escapeHtml(label)}</strong><span>Loads when visible</span></span><button type="button" class="excalidraw-embed-placeholder-btn diagram-preview-placeholder-btn" data-embed-key="${escapeHtml(embedKey)}">Load diagram</button></span></span>`;
}

function createDrawioPlaceholder({ embedKey, label, target }) {
  return `<span class="drawio-embed-placeholder diagram-preview-shell" data-drawio-key="${escapeHtml(embedKey)}" data-drawio-target="${escapeHtml(target)}" data-drawio-label="${escapeHtml(label)}" data-drawio-mode="view"><span class="drawio-embed-placeholder-card diagram-preview-placeholder-card"><span class="drawio-embed-placeholder-copy diagram-preview-placeholder-copy"><strong>${escapeHtml(label)}</strong><span>Loads when visible</span></span><button type="button" class="drawio-embed-placeholder-btn diagram-preview-placeholder-btn" data-drawio-key="${escapeHtml(embedKey)}">Load diagram</button></span></span>`;
}

function createBaseFileEmbedPlaceholder({ embedKey, label, target, viewName = '', sourceFilePath = '' }) {
  const sourceFileAttribute = sourceFilePath ? ` data-base-source-path="${escapeHtml(sourceFilePath)}"` : '';
  const viewAttribute = viewName ? ` data-base-view="${escapeHtml(viewName)}"` : '';
  return `<span class="bases-embed-placeholder diagram-preview-shell" data-base-key="${escapeHtml(embedKey)}" data-base-path="${escapeHtml(target)}" data-base-label="${escapeHtml(label)}"${viewAttribute}${sourceFileAttribute}><span class="diagram-preview-placeholder-card"><span class="diagram-preview-placeholder-copy"><strong>${escapeHtml(label)}</strong><span>Loads query results when preview renders</span></span></span></span>`;
}

function resolveWikiImageAttachmentPath(target = '', sourceFilePath = '') {
  const trimmed = String(target ?? '').trim().replace(/^\/+/u, '');
  if (!trimmed) {
    return '';
  }

  if (trimmed.startsWith('../') || trimmed.startsWith('./')) {
    const resolved = resolveVaultRelativePath(sourceFilePath, trimmed);
    return isImageAttachmentFilePath(resolved) ? resolved : '';
  }

  return isImageAttachmentFilePath(trimmed) ? trimmed : '';
}

export function renderWikiEmbed(match, { attachmentApiPath, sourceFilePath, occurrence }) {
  const target = match[1].trim();
  const viewName = (match[2] || '').trim();
  const label = (match[3] || target).trim();
  const options = { embedKey: target + '#' + occurrence, target };
  if (/\.base$/i.test(target)) {
    return createBaseFileEmbedPlaceholder({
      embedKey: `${target}#${viewName || 'default'}#${occurrence}`,
      label: normalizePreviewTypography(label.replace(/\.base$/i, '')),
      sourceFilePath, target, viewName,
    });
  }
  if (/\.excalidraw$/i.test(target)) {
    return createExcalidrawPlaceholder({ ...options, label: normalizePreviewTypography(label.replace(/\.excalidraw$/i, '')) });
  }
  if (/\.drawio$/i.test(target)) {
    return createDrawioPlaceholder({ ...options, label: normalizePreviewTypography(label.replace(/\.drawio$/i, '')) });
  }
  if (/\.(?:mmd|mermaid)$/i.test(target)) {
    return createMermaidEmbedShell({ ...options, label: normalizePreviewTypography(label.replace(/\.(?:mmd|mermaid)$/i, '')) });
  }
  if (isImageAttachmentFilePath(target)) {
    const path = resolveWikiImageAttachmentPath(target, sourceFilePath);
    const alt = normalizePreviewTypography(label.replace(/\.(?:png|jpe?g|webp|gif|svg)$/i, ''));
    return path
      ? `<img src="${escapeHtml(`${attachmentApiPath}?path=${encodeURIComponent(path)}`)}" alt="${escapeHtml(alt)}" loading="lazy" decoding="async">`
      : `<a class="wiki-link wiki-link-new" href="#" data-wiki-target="${escapeHtml(target)}" title="${escapeHtml(`Missing "${target}"`)}">${escapeHtml(normalizePreviewTypography(label))}</a>`;
  }
  return createPlantUmlEmbedShell({ ...options, label: normalizePreviewTypography(label.replace(/\.(?:puml|plantuml)$/i, '')) });
}

const arrows = new Map([
  ['<->', '↔'],
  ['<=>', '⇔'],
  ['->', '→'],
  ['<-', '←'],
  ['=>', '⇒'],
]);

export const previewArrowPattern = /<->|<=>|->|<-|=>/gu;

export function normalizePreviewTypography(content = '') {
  return String(content).replace(previewArrowPattern, (arrow) => arrows.get(arrow));
}

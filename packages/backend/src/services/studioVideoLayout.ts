import type { Box } from './studioVisualAssets.js';

export type DiagramRelationship = 'flow' | 'compare' | 'list' | 'chart';

export function videoSafeLayout(w: number, h: number) {
  const x = w * 0.055, safeWidth = w - 2 * x;
  const bottom = h * 0.944;
  const fontFloor = h * 0.031;
  const captionLine = Math.max(26, h * 0.038);
  const captionHeight = 2 * captionLine + h * 0.026;
  const contentTop = h * 0.21;
  return {
    title: { x, y: h * 0.058, w: safeWidth, h: h * 0.135 },
    content: { x, y: contentTop, w: safeWidth, h: bottom - captionHeight - h * 0.018 - contentTop },
    caption: { x, w: safeWidth, bottom, line: captionLine, fontFloor },
    fontFloor,
  };
}

export function solveDiagram(area: Box, count: number, relationship: DiagramRelationship) {
  if (!count) return [];
  const wide = area.w >= 1.25 * area.h;
  // In portrait, keep short flows in reading order from top to bottom.
  const portraitFlow = area.h >= area.w * 1.15 && relationship === 'flow' && count <= 3;
  const verticalList = (relationship === 'list' && count <= 3) || portraitFlow;
  const columns = relationship === 'chart' ? count : verticalList ? 1
    : Math.min(count, wide || relationship === 'compare' && count === 3 && area.w >= area.h ? 3 : 2);
  const rows = Math.ceil(count / columns);
  const gutter = Math.min(area.w, area.h) * 0.022;
  const rowHeight = (area.h - (rows - 1) * gutter) / rows;
  return Array.from({ length: count }, (_, index): Box => {
    const row = Math.floor(index / columns);
    const length = Math.min(columns, count - row * columns);
    const position = index % columns;
    const col = relationship === 'flow' && row % 2 ? length - 1 - position : position;
    const width = (area.w - (length - 1) * gutter) / length;
    return { x: area.x + col * (width + gutter), y: area.y + row * (rowHeight + gutter), w: width, h: rowHeight };
  });
}

import type { MapData } from '../../../shared/studioReports.js';
import { downloadFile } from './download';

export const NODE_WIDTH = 192;
export const NODE_HEIGHT = 62;
const COLUMN = 250;
const ROW = 84;
const PADDING = 28;
const COLORS = ['#284873', '#25415d', '#25483f', '#453655'];

export function layoutMap(data: MapData, expanded?: ReadonlySet<number>) {
  const children = data.nodes.map(() => [] as number[]);
  data.nodes.forEach(({ parent }, index) => { if (parent >= 0) children[parent].push(index); });
  const points: { id: number; x: number; y: number; depth: number }[] = [];
  let leaf = 0;
  let maxDepth = 0;
  function visit(id: number, depth: number): number {
    maxDepth = Math.max(maxDepth, depth);
    const point = { id, x: PADDING + depth * COLUMN, y: 0, depth };
    points.push(point);
    const visible = !expanded || expanded.has(id) ? children[id] : [];
    if (visible.length) {
      const heights = visible.map(child => visit(child, depth + 1));
      point.y = (heights[0] + heights[heights.length - 1]) / 2;
    } else point.y = PADDING + leaf++ * ROW;
    return point.y;
  }
  visit(0, 0);
  return {
    points, children, byId: new Map(points.map(point => [point.id, point])),
    width: PADDING * 2 + maxDepth * COLUMN + NODE_WIDTH,
    height: PADDING * 2 + (leaf - 1) * ROW + NODE_HEIGHT,
  };
}

type Point = ReturnType<typeof layoutMap>['points'][number];

export function connector(parent: Point, child: Point) {
  const x = parent.x + NODE_WIDTH;
  const y = parent.y + NODE_HEIGHT / 2;
  const end = child.y + NODE_HEIGHT / 2;
  const middle = (x + child.x) / 2;
  return `M ${x} ${y} C ${middle} ${y}, ${middle} ${end}, ${child.x} ${end}`;
}

export function mapColor(depth: number) {
  return COLORS[depth % COLORS.length];
}

export function labelLines(label: string) {
  const chars = Array.from(label.trim());
  const lines: string[] = [];
  for (let offset = 0; offset < chars.length && lines.length < 3;) {
    const slice = chars.slice(offset, offset + 20).join('');
    const space = slice.lastIndexOf(' ');
    const line = offset + 20 < chars.length && space > 10 ? slice.slice(0, space) : slice;
    offset += Array.from(line).length;
    while (chars[offset] === ' ') offset++;
    lines.push(line + (lines.length === 2 && offset < chars.length ? '…' : ''));
  }
  return lines;
}

const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const escape = (value: string) => Array.from(value).filter(char => char >= ' ' || char === '\n' || char === '\t').join('').replace(/[&<>"']/g, char => entities[char]);

export function mapSvg(data: MapData, title: string, maxDimension = Infinity) {
  const { points, byId, width, height } = layoutMap(data);
  const scale = Math.min(1, maxDimension / Math.max(width, height));
  const links = points.slice(1).map(point => `<path d="${connector(byId.get(data.nodes[point.id].parent)!, point)}"/>`).join('');
  const nodes = points.map(({ id, x, y, depth }) => {
    const { label, detail } = data.nodes[id];
    const lines = labelLines(label);
    const caption = lines.map((line, index) => `<text x="${NODE_WIDTH / 2}" y="${34 + (index - (lines.length - 1) / 2) * 16}">${escape(line)}</text>`).join('');
    return `<g transform="translate(${x} ${y})"><title>${escape(label)}</title><desc>${escape(detail)}</desc><rect width="${NODE_WIDTH}" height="${NODE_HEIGHT}" rx="12" fill="${mapColor(depth)}"/>${caption}</g>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.max(1, Math.round(width * scale))}" height="${Math.max(1, Math.round(height * scale))}" viewBox="0 0 ${width} ${height}"><title>${escape(title)}</title><rect width="100%" height="100%" fill="#101822"/><g fill="none" stroke="#6386aa" stroke-width="2">${links}</g><g fill="#eef5fb" font-family="system-ui,sans-serif" font-size="13" text-anchor="middle">${nodes}</g></svg>`;
}

export async function exportMap(data: MapData, title: string, format: 'svg' | 'png') {
  const filename = title.replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 80) || 'mind-map';
  const mime = 'image/svg+xml;charset=utf-8';
  if (format === 'svg') {
    downloadFile(mapSvg(data, title), `${filename}.svg`, mime);
    return;
  }
  const url = URL.createObjectURL(new Blob([mapSvg(data, title, 4096)], { type: mime }));
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('Could not render the map image.'));
      image.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas is unavailable.');
    context.drawImage(image, 0, 0);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('PNG encoding failed.');
    downloadFile(blob, `${filename}.png`, 'image/png');
  } finally { URL.revokeObjectURL(url); }
}

import type { Box, Canvas } from './studioVisualAssets.js';

type ElementKind = 'title' | 'label' | 'caption-text' | 'caption' | 'content' | 'icon' | 'decoration' | 'line' | 'character';
type RGB = [number, number, number];
type Element = { kind: ElementKind; name: string; box: Box; fontHeight?: number; contrast?: number };
type Missing = { name: string; query: string };
export type VideoFrameAudit = { width: number; height: number; elements: Element[]; missingNodes: Missing[] };
export type VideoLintIssue = { rule: string; element: string; message: string };

const audits = new WeakMap<Canvas, VideoFrameAudit>();
export const isAuditingVideoFrame = (ctx: Canvas) => audits.has(ctx);

export function auditVideoFrame(ctx: Canvas, width: number, height: number, draw: () => void): VideoFrameAudit {
  const audit: VideoFrameAudit = { width, height, elements: [], missingNodes: [] };
  audits.set(ctx, audit);
  try { draw(); }
  finally { audits.delete(ctx); }
  return audit;
}

function transformedBox(ctx: Canvas, box: Box) {
  const { a, b, c, d, e, f } = ctx.getTransform();
  const points = [[box.x, box.y], [box.x + box.w, box.y], [box.x, box.y + box.h], [box.x + box.w, box.y + box.h]]
    .map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
  const x = Math.min(...points.map(point => point[0])), y = Math.min(...points.map(point => point[1]));
  return { x, y, w: Math.max(...points.map(point => point[0])) - x, h: Math.max(...points.map(point => point[1])) - y };
}

const linear = (channel: number) => {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]: RGB) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);

export function contrastRatio(a: RGB, b: RGB) {
  const first = luminance(a), second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

function sampledContrast(ctx: Canvas, box: Box, audit: VideoFrameAudit, color: string) {
  if (!/^#[a-f0-9]{6}$/i.test(color)) return;
  const channels = [1, 3, 5].map(index => Number.parseInt(color.slice(index, index + 2), 16)) as RGB;
  const left = Math.max(0, Math.floor(box.x)), top = Math.max(0, Math.floor(box.y));
  const width = Math.min(audit.width, Math.ceil(box.x + box.w)) - left;
  const height = Math.min(audit.height, Math.ceil(box.y + box.h)) - top;
  if (width <= 0 || height <= 0) return;
  const pixels = ctx.getImageData(left, top, width, height).data;
  const ratios: number[] = [];
  for (const y of [0.25, 0.5, 0.75]) {
    for (const x of [0.15, 0.5, 0.85]) {
      const at = (Math.floor(y * height) * width + Math.floor(x * width)) * 4;
      const backdrop: RGB = [pixels[at], pixels[at + 1], pixels[at + 2]];
      const ink = channels.map((channel, index) => ctx.globalAlpha * channel + (1 - ctx.globalAlpha) * backdrop[index]) as RGB;
      ratios.push(contrastRatio(ink, backdrop));
    }
  }
  return Math.min(...ratios);
}

export function trackVideoElement(ctx: Canvas, kind: ElementKind, name: string, box: Box, text?: { size: number; color: string },
  graphicContrast?: number) {
  const audit = audits.get(ctx);
  if (!audit) return;
  const bounds = transformedBox(ctx, box);
  const transform = text ? ctx.getTransform() : undefined;
  audit.elements.push({
    kind, name, box: bounds,
    fontHeight: text && transform ? text.size * Math.hypot(transform.c, transform.d) : undefined,
    contrast: text ? sampledContrast(ctx, bounds, audit, text.color) : graphicContrast,
  });
}

export function trackMissingVideoNode(ctx: Canvas, name: string, query: string) {
  audits.get(ctx)?.missingNodes.push({ name, query });
}

const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const size = (box: Box) => Math.max(box.w, box.h);

export function lintVideoFrame(audit: VideoFrameAudit): VideoLintIssue[] {
  const issues: VideoLintIssue[] = [];
  const add = (rule: string, element: string, message: string) => issues.push({ rule, element, message });
  const marginX = audit.width * 0.05, marginY = audit.height * 0.05;
  const icons = audit.elements.filter(element => element.kind === 'icon');
  const smallest = Math.min(...icons.map(element => size(element.box)));
  const content = audit.elements.find(element => element.kind === 'content');
  for (const element of audit.elements) {
    const { box, name, kind, fontHeight, contrast } = element;
    if (fontHeight !== undefined) {
      const percent = kind === 'title' ? 5 : 3;
      const actual = fontHeight / audit.height * 100;
      if (actual < percent) add('text-size', name, `Text is ${actual.toFixed(1)}% of frame height; requires at least ${percent}%.`);
      const minimum = kind === 'title' || actual >= 5 ? 3 : 4.5;
      if (contrast !== undefined && contrast < minimum) add('contrast', name, `Contrast is ${contrast.toFixed(2)}:1; requires ${minimum}:1.`);
    }
    if (kind === 'icon' && contrast !== undefined && contrast < 3) {
      add('contrast', name, `Subject glyph contrast is ${contrast.toFixed(2)}:1; requires 3:1.`);
    }
    if (box.x < marginX - 0.5 || box.y < marginY - 0.5 ||
      box.x + box.w > audit.width - marginX + 0.5 || box.y + box.h > audit.height - marginY + 0.5) {
      add('safe-margin', name, 'Extends outside the 5% safe margin.');
    }
    if (kind === 'caption' && content && overlaps(box, content.box)) add('caption-overlap', name, 'Caption overlaps the main content region.');
    if (kind === 'decoration' && size(box) > smallest + 0.5) add('decoration-size', name, 'Decoration is larger than a rendered subject icon.');
  }
  for (const node of audit.missingNodes) add('missing-icon', node.name, `No icon or fallback glyph for "${node.query}".`);
  return issues;
}

import type { Cue } from './studioAudio.js';
import type { StylePack } from './studioStyleRegistry.js';
import { contrastRatio, isAuditingVideoFrame, trackVideoElement } from './studioVideoLint.js';
import { videoSafeLayout } from './studioVideoLayout.js';
import { box, type Box, type Canvas } from './studioVisualAssets.js';

function rgb(hex: string): [number, number, number] {
  return [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

export function blendVideoColor(a: string, b: string, mix: number) {
  const other = rgb(b);
  return '#' + rgb(a).map((value, index) => Math.round(value + (other[index] - value) * mix).toString(16).padStart(2, '0')).join('');
}

export function videoInk(preferred: string, background: string, minimum = 4.5) {
  const base = rgb(background);
  if (contrastRatio(rgb(preferred), base) >= minimum) return preferred;
  return contrastRatio([0, 0, 0], base) >= contrastRatio([255, 255, 255], base) ? '#000000' : '#ffffff';
}

export const videoColorContrast = (ink: string, surface: string) => contrastRatio(rgb(ink), rgb(surface));

function wrap(ctx: Canvas, value: string, width: number, maxRows: number) {
  const result: string[] = [];
  for (const word of value.trim().split(/\s+/u)) {
    const last = result.length - 1;
    const candidate = last < 0 ? word : result[last] + ' ' + word;
    if (last < 0 || result.length < maxRows && ctx.measureText(candidate).width > width) result.push(word);
    else result[last] = candidate;
  }
  return result;
}

export function drawFittedText(ctx: Canvas, value: string, area: Box, settings: {
  size: number; font: string; weight: number; ink: string; kind: 'title' | 'label'; rows?: number; italic?: boolean; align?: 'left' | 'center';
}) {
  const { size, font, weight, ink, kind, rows = 1, align = 'left' } = settings;
  ctx.save();
  ctx.font = `${settings.italic ? 'italic ' : ''}${weight} ${size}px ${font}`;
  ctx.fillStyle = ink; ctx.textBaseline = 'middle'; ctx.textAlign = align;
  const line = size * 1.15;
  const contents = wrap(ctx, value, area.w, rows);
  contents.forEach((text, i) => {
    const x = align === 'center' ? area.x + area.w / 2 : area.x;
    const y = area.y + area.h / 2 + (i - (contents.length - 1) / 2) * line;
    if (isAuditingVideoFrame(ctx)) {
      const width = Math.min(area.w, ctx.measureText(text).width);
      trackVideoElement(ctx, kind, text, { x: x - (align === 'center' ? width / 2 : 0), y: y - size / 2, w: width, h: size }, { size, color: ink });
    }
    ctx.fillText(text, x, y, area.w);
  });
  ctx.restore();
}

export function drawStudioCaption(ctx: Canvas, cue: Cue, time: number, w: number, h: number, pack: StylePack, highContrast: boolean) {
  const { caption: safe } = videoSafeLayout(w, h);
  const { captionStyle, tokens: { fonts } } = pack;
  const fontSize = Math.max(safe.fontFloor, Math.min(safe.line * 0.91, captionStyle.fontSize));
  const background = highContrast ? captionStyle.highContrastBg : captionStyle.bg;
  const ink = videoInk(captionStyle.text, background);
  const emphasis = videoInk(captionStyle.highlight, background);
  const rows = cue.text.split('\n').slice(0, 2);
  ctx.save();
  ctx.font = `${fonts.bodyWeight} ${fontSize}px ${fonts.caption}`;
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  const widths = rows.map(row => ctx.measureText(row).width);
  const padding = w * 0.018;
  const width = Math.min(safe.w, Math.max(...widths) + 2 * padding);
  const height = rows.length * safe.line + h * 0.026;
  const pill = { x: (w - width) / 2, y: safe.bottom - height, w: width, h: height };
  // Keep the sampled glyph region inside the opaque portion of the pill.
  const radius = Math.min(captionStyle.radius, height / 2, padding);
  trackVideoElement(ctx, 'caption', 'Caption pill', pill);
  box(ctx, pill, background, radius);
  const active = cue.words?.findIndex(word => time >= word.start && time < word.end) ?? -1;
  let wordIndex = 0;
  rows.forEach((row, i) => {
    const scale = Math.min(1, (width - 2 * padding) / Math.max(1, widths[i]));
    ctx.save();
    ctx.translate((w - widths[i] * scale) / 2, pill.y + h * 0.013 + (i + 0.5) * safe.line);
    ctx.scale(scale, 1);
    for (const match of row.matchAll(/\S+/gu)) {
      const color = wordIndex++ === active ? emphasis : ink;
      const x = ctx.measureText(row.slice(0, match.index)).width;
      ctx.fillStyle = color;
      if (isAuditingVideoFrame(ctx)) trackVideoElement(ctx, 'caption-text', match[0], {
        x, y: -fontSize / 2, w: ctx.measureText(match[0]).width, h: fontSize,
      }, { size: fontSize, color });
      ctx.fillText(match[0], x, 0);
    }
    ctx.restore();
  });
  ctx.restore();
}

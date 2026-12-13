import { isAuditingVideoFrame, trackVideoElement } from './studioVideoLint.js';
import { Path2D } from '@napi-rs/canvas';
import { studioLucideIcons } from './studioLucideIcons.js';
import type { VideoTheme } from './studioVideoThemes.js';
import type { Canvas } from './studioVisualAssets.js';

export type StudioIcon = keyof typeof studioLucideIcons;
const tags: Partial<Record<StudioIcon, readonly string[]>> = {
  fan: ['fan intake', 'case fan', 'cooling fan', 'exhaust fan', 'ventilator'],
  heater: ['radiator', 'heat exchanger'], zap: ['lightning bolt', 'lightning', 'electric bolt'],
  lightbulb: ['light bulb', 'bulb', 'lamp'], server: ['server rack'], box: ['container', 'package'],
  network: ['network switch', 'network topology'], 'user-round': ['person', 'learner', 'user'],
  'file-text': ['document', 'text file'], 'chart-no-axes-column': ['bar chart', 'metrics'],
  droplet: ['water', 'water drop', 'water droplet'], wind: ['airflow', 'wind gust'],
  thermometer: ['temperature sensor'], faucet: ['water valve', 'irrigation valve', 'tap'],
  route: ['supply line', 'water supply line', 'irrigation line', 'water pipe'], sprout: ['seedling', 'plant roots'],
  'circuit-board': ['motherboard', 'printed circuit board'], cpu: ['processor', 'computer chip'],
  'memory-stick': ['ram', 'memory module'], settings: ['gear', 'cog'], gauge: ['pressure gauge', 'speedometer', 'soil sensor', 'soil moisture sensor', 'moisture sensor'],
  'cloud-rain': ['rain', 'precipitation'], flame: ['fire'],
};
const tokenize = (text: string) => new Set(text.toLowerCase().match(/[a-z0-9]+/g)?.filter(word => !['a', 'an', 'the', 'icon', 'of'].includes(word)) ?? []);
const catalog = (Object.keys(studioLucideIcons) as StudioIcon[]).flatMap(name =>
  [name, ...(tags[name] ?? [])].map(label => ({ name, tokens: tokenize(label) })));

const irrigationIcons = new Set<StudioIcon>(['gauge', 'thermometer', 'faucet', 'route', 'droplet']);

export function studioIconThreshold() {
  const configured = Number(process.env.STUDIO_VIDEO_ICON_THRESHOLD ?? 0.7);
  return Number.isFinite(configured) && configured > 0 && configured <= 1 ? configured : 0.7;
}

export function matchStudioIcon(description: string, threshold = studioIconThreshold()): StudioIcon | undefined {
  const query = tokenize(description);
  let best: StudioIcon | undefined, score = 0, ambiguous = false;
  const irrigation = /\b(?:soil|moisture) sensor\b|\bwater valve\b|\bsupply line\b/i.test(description.replace(/[^\p{L}\p{N}]+/gu, ' '));
  for (const candidate of catalog) {
    if (irrigation && !irrigationIcons.has(candidate.name)) continue;
    const count = [...candidate.tokens].filter(token => query.has(token)).length;
    const similarity = count / (query.size + candidate.tokens.size - count);
    if (similarity > score) {
      best = candidate.name; score = similarity; ambiguous = false;
    } else if (similarity === score && candidate.name !== best) ambiguous = true;
  }
  return score >= threshold && !ambiguous ? best : undefined;
}

const outlines = new Map<StudioIcon, Path2D>();
function outline(icon: StudioIcon) {
  const existing = outlines.get(icon);
  if (existing) return existing;
  const result = new Path2D();
  for (const [kind, node] of studioLucideIcons[icon]) {
    const attrs: Record<string, string | undefined> = node;
    if (kind === 'path') result.addPath(new Path2D(attrs.d));
    else if (kind === 'circle') {
      const x = Number(attrs.cx), y = Number(attrs.cy), r = Number(attrs.r);
      result.moveTo(x + r, y); result.arc(x, y, r, 0, Math.PI * 2);
    } else if (kind === 'rect') {
      result.roundRect(Number(attrs.x ?? 0), Number(attrs.y ?? 0), Number(attrs.width), Number(attrs.height), Number(attrs.rx ?? 0));
    } else if (kind === 'line') {
      result.moveTo(Number(attrs.x1), Number(attrs.y1)); result.lineTo(Number(attrs.x2), Number(attrs.y2));
    } else if (kind === 'ellipse') {
      const x = Number(attrs.cx), y = Number(attrs.cy), rx = Number(attrs.rx), ry = Number(attrs.ry);
      result.moveTo(x + rx, y); result.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    }
  }
  outlines.set(icon, result);
  return result;
}

export type StudioIconMode = 'outline' | 'filled' | 'duotone' | 'flat-color' | 'isometric';
export type StudioGlyph = { icon: StudioIcon; badge?: never } | { badge: string; icon?: never };

export function resolveStudioGlyph(query: string, index: number): StudioGlyph {
  const icon = matchStudioIcon(query);
  return icon ? { icon } : { badge: String(index + 1) };
}

export function drawStudioGlyph(ctx: Canvas, glyph: StudioGlyph, x: number, y: number, size: number,
  colors: { ink: string; accent: string; plate: string; inverse: string }, style: VideoTheme['stroke'], mode: StudioIconMode, drawProgress = 1) {
  ctx.save();
  ctx.translate(x - size / 2, y - size / 2);
  ctx.scale(size / 24, size / 24);
  if (glyph.badge || mode === 'filled' || mode === 'duotone' || mode === 'isometric') {
    if (mode === 'isometric') {
      ctx.fillStyle = colors.accent;
      ctx.beginPath(); ctx.moveTo(3, 8); ctx.lineTo(10, 3); ctx.lineTo(21, 5);
      ctx.lineTo(21, 17); ctx.lineTo(14, 22); ctx.lineTo(3, 20); ctx.closePath(); ctx.fill();
    }
    ctx.fillStyle = mode === 'filled' ? colors.ink : colors.plate;
    ctx.beginPath(); ctx.roundRect(3, mode === 'isometric' ? 7 : 3, mode === 'isometric' ? 15 : 18, mode === 'isometric' ? 13 : 18, 4); ctx.fill();
  }
  if (glyph.icon === undefined) {
    ctx.fillStyle = mode === 'filled' ? colors.inverse : colors.ink;
    ctx.font = '700 12px sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const cx = mode === 'isometric' ? 10.5 : 12, cy = mode === 'isometric' ? 13.5 : 12;
    if (isAuditingVideoFrame(ctx)) {
      const width = ctx.measureText(glyph.badge).width;
      trackVideoElement(ctx, 'label', `Badge ${glyph.badge}`, { x: cx - width / 2, y: cy - 6, w: width, h: 12 },
        { size: 12, color: ctx.fillStyle });
    }
    ctx.fillText(glyph.badge, cx, cy);
  } else {
    const framed = mode === 'filled' || mode === 'duotone' || mode === 'isometric';
    if (framed) {
      ctx.translate(mode === 'isometric' ? 3.5 : 4, mode === 'isometric' ? 6.5 : 4);
      ctx.scale(mode === 'isometric' ? 0.59 : 0.67, mode === 'isometric' ? 0.59 : 0.67);
    }
    ctx.strokeStyle = mode === 'filled' ? colors.inverse : mode === 'flat-color' ? colors.accent : colors.ink;
    ctx.lineWidth = Math.max(style.iconWidth, mode === 'filled' || mode === 'flat-color' ? 2.9 : 2.1);
    ctx.lineCap = style.cap; ctx.lineJoin = style.join;
    if (drawProgress < 1) {
      ctx.setLineDash([72, 72]);
      ctx.lineDashOffset = 72 * (1 - drawProgress);
    }
    ctx.stroke(outline(glyph.icon));
  }
  ctx.restore();
}

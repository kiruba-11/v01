import type { StylePack } from './studioStyleRegistry.js';
import type { VideoScene } from './studioVideoScene.js';
import { blendVideoColor, drawFittedText, videoInk } from './studioVideoTypography.js';
import { box, clamp, disk, ease, line, type Box, type Canvas } from './studioVisualAssets.js';

export function drawInfographic(ctx: Canvas, chart: NonNullable<VideoScene['chart']>, pack: StylePack,
  area: Box, font: number, time: number, animated: boolean) {
  const { x, y, w, h } = area;
  const { palette, fonts } = pack.tokens;
  const n = chart.bars.length;
  const focus = chart.bars.reduce((a, bar, index) => bar.value > chart.bars[a].value ? index : a, 0);
  const t = animated ? ease(clamp(time / 1.25)) : 1;
  const surface = palette.surface;
  const accent = videoInk(palette.accent, surface, 3);
  const primary = videoInk(palette.ink, surface, 4.5);
  const size = font * 1.12;
  const show = (value: number) => t === 1 ? String(value) : String(Number((value * t).toPrecision(5)));
  const write = (value: string, bounds: Box, fill = surface) => drawFittedText(ctx, value, bounds, {
    font: fonts.body, size, weight: fonts.bodyWeight, ink: videoInk(palette.ink, fill), kind: 'label', align: 'center',
  });
  box(ctx, area, surface, 10);
  const callout = { x: x + w * 0.1, y: y + font * 0.42, w: w * 0.8, h: font * 1.7 };
  const calloutBg = blendVideoColor(surface, accent, 0.13);
  box(ctx, callout, calloutBg, 8);
  write(chart.bars[focus].label + ' · ' + show(chart.bars[focus].value) + (chart.kind === 'progress' ? '%' : ''), callout, calloutBg);
  const plot = { x: x + w * 0.035, y: y + font * 2.3, w: w * 0.93, h: h - font * 2.65 };
  const tone = (index: number) => index === focus ? primary : accent;
  if (chart.kind === 'progress') {
    chart.bars.forEach((entry, index) => {
      const row = plot.h / n;
      const midpoint = plot.y + (index + 0.5) * row;
      const label = { x: plot.x, w: plot.w * 0.29, y: midpoint - size / 2, h: size };
      write(entry.label, label);
      write(show(entry.value) + '%', { ...label, x: plot.x + plot.w * 0.77, w: plot.w * 0.23 });
      const track = { x: plot.x + plot.w * 0.31, y: midpoint - row * 0.17, w: plot.w * 0.44, h: row * 0.34 };
      box(ctx, track, calloutBg, 4);
      box(ctx, { ...track, w: track.w * (entry.value / 100) * t }, tone(index), 4);
    });
    return;
  }
  if (chart.kind === 'donut') {
    const divisor = Math.max(...chart.bars.map(entry => entry.value));
    const sum = chart.bars.reduce((total, entry) => total + entry.value / divisor, 0);
    const radius = Math.min(plot.w * 0.19, plot.h * 0.38);
    const cx = plot.x + plot.w * 0.26, cy = plot.y + plot.h / 2;
    let angle = -Math.PI / 2;
    chart.bars.forEach((entry, index) => {
      const next = angle + entry.value / divisor / sum * Math.PI * 2;
      if (next > angle) {
        ctx.beginPath();
        ctx.arc(cx, cy, radius, angle, angle + Math.max(0, (next - angle) * t - 0.035));
        ctx.strokeStyle = tone(index); ctx.lineWidth = radius * 0.49; ctx.stroke();
        angle = next;
      }
      const row = plot.h / n, middle = plot.y + (index + 0.5) * row;
      disk(ctx, plot.x + plot.w * 0.51, middle, Math.min(row * 0.16, font * 0.25), tone(index));
      write(entry.label + ' · ' + show(entry.value), { x: plot.x + plot.w * 0.55, y: middle - size / 2, w: plot.w * 0.45, h: size });
    });
    return;
  }
  const min = Math.min(0, ...chart.bars.map(entry => entry.value));
  const max = Math.max(0, ...chart.bars.map(entry => entry.value));
  const divisor = Math.max(1, Math.abs(min), Math.abs(max));
  const extent = max / divisor - min / divisor || 1;
  const drawingHeight = plot.h - font * 3.6;
  const zero = plot.y + font * 1.4 + drawingHeight * (max / divisor / extent);
  line(ctx, plot.x, zero, plot.x + plot.w, zero, accent, 1.5);
  const stride = plot.w / n;
  const point = chart.bars.map((entry, i) => ({
    x: plot.x + stride * (i + 0.5),
    y: zero - entry.value / divisor / extent * drawingHeight * t,
  }));
  if (chart.kind === 'line') point.slice(1).forEach((p, i) => line(ctx, point[i].x, point[i].y, p.x, p.y, accent, 4));
  chart.bars.forEach((entry, index) => {
    const { x, y } = point[index];
    if (chart.kind === 'line') disk(ctx, x, y, 6, tone(index));
    else box(ctx, { x: x - stride * 0.28, y: Math.min(y, zero), w: stride * 0.56, h: Math.max(1, Math.abs(zero - y)) }, tone(index), 4);
    const above = chart.kind === 'line' || entry.value >= 0;
    const valueArea = { x: x - stride * 0.48, y: y + (above ? -size - 1 : 2), w: stride * 0.96, h: size };
    if (chart.kind === 'line') box(ctx, valueArea, surface, 0);
    write(show(entry.value), valueArea);
    write(entry.label, { x: x - stride * 0.48, y: plot.y + plot.h - size, w: stride * 0.96, h: size });
  });
}

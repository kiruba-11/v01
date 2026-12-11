import type { Image } from '@napi-rs/canvas';
import type { Cue } from './studioAudio.js';
import type { Scene, VideoDirection, ResolvedVideoRequest } from './studioMediaTypes.js';
import { box, clamp, cover, disk, ease, identifyObject, illustration, line, sceneDirection, sceneObjectKind, type Box, type Canvas } from './studioVisualAssets.js';
import { activeCharacterBeat, actorProgress, characterIdentity, defaultCharacterDirection, drawCharacter } from './studioCharacters.js';

type Theme = { bg: string; ink: string; accent: string; alt: string; surface: string };
const themes: Record<ResolvedVideoRequest['style'], Theme> = {
  motion: { bg: '#111528', ink: '#f6f2ff', accent: '#83f3ce', alt: '#b5a3fb', surface: '#262f4d' },
  documentary: { bg: '#101c21', ink: '#fff7e6', accent: '#f4bf81', alt: '#a4c5b4', surface: '#293e43' },
  infographic: { bg: '#edf6f4', ink: '#162f3d', accent: '#166968', alt: '#ab3f29', surface: '#fffefa' },
  illustrated: { bg: '#cee2f2', ink: '#253249', accent: '#a33735', alt: '#275b65', surface: '#f9e6b9' },
  whiteboard: { bg: '#fbf8ef', ink: '#24272e', accent: '#205c99', alt: '#a83d4b', surface: '#efe7d6' },
  '3d': { bg: '#0b1325', ink: '#edf5ff', accent: '#79c7ff', alt: '#ccb8ff', surface: '#213552' },
  editorial: { bg: '#f0e3d0', ink: '#231a1f', accent: '#9d3e2a', alt: '#2a5046', surface: '#fffaed' },
  reference: { bg: '#fff2de', ink: '#211a1e', accent: '#b43c21', alt: '#233e9d', surface: '#ffffff' },
  stickman: { bg: '#faf2df', ink: '#292631', accent: '#a63931', alt: '#415e76', surface: '#fcf7ea' },
  character: { bg: '#cce6dc', ink: '#24343c', accent: '#934644', alt: '#386477', surface: '#ffe5b4' },
  'whiteboard-story': { bg: '#f9f7f0', ink: '#32302b', accent: '#4964a0', alt: '#b04b32', surface: '#ffffff' },
  cinematic: { bg: '#101426', ink: '#fff4db', accent: '#ecae6b', alt: '#8ecae7', surface: '#283d56' },
  educational: { bg: '#e7f4fa', ink: '#183446', accent: '#106a74', alt: '#ae492f', surface: '#fbffff' },
};
const mood: Record<VideoDirection['palette'], string> = { warm: '#ed965f', cool: '#9ac9ff', earth: '#93ae7a', mono: '#9da3ae' };
type Frame = {
  ctx: Canvas; request: ResolvedVideoRequest; scene: Scene; dir: VideoDirection; theme: Theme; area: Box; progress: number;
  time: number; cues: Cue[]; seed: number; image?: Image; w: number; h: number; tall: boolean; shot: number;
};

function jitter(seed: number, n: number) {
  const x = Math.imul(seed ^ Math.imul(n + 1, 0x9e3779b9), 0x85ebca6b);
  return ((x ^ (x >>> 16)) >>> 0) / 0x100000000;
}
function words(text: string) { return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' '); }
export function revealTime(object: { reveal: number; mention?: string; label?: string }, cues: Cue[], duration: number) {
  const at = object.reveal * duration;
  const phrase = words(object.mention ?? object.label ?? '');
  if (!phrase) return at;
  const combined = words(cues.map(cue => cue.text).join(' '));
  if (!(' ' + combined + ' ').includes(' ' + phrase + ' ')) return at;
  const first = phrase.split(' ')[0];
  const index = cues.findIndex((cue, n) => (' ' + words(cue.text + ' ' + (cues[n + 1]?.text || '')) + ' ').includes(' ' + phrase + ' ')
    && words(cue.text).split(' ').includes(first));
  return index < 0 ? at : Math.min(duration * 0.92, cues[index].start);
}

function text(ctx: Canvas, value: string, x: number, y: number, width: number, height: number, color: string,
  font = 'sans-serif', max = 58, rows = 2, align: Canvas['textAlign'] = 'left') {
  if (!value || width <= 0 || height <= 0) return;
  ctx.save(); ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = 'middle';
  let size = Math.min(max, height), lines: string[] = [];
  while (size >= 11) {
    ctx.font = `700 ${size}px ${font}`;
    const pieces = value.trim().split(/\s+/);
    lines = [];
    let row = '';
    for (const piece of pieces) {
      const candidate = row ? row + ' ' + piece : piece;
      if (row && ctx.measureText(candidate).width > width) { lines.push(row); row = piece; }
      else row = candidate;
    }
    if (row) lines.push(row);
    if (lines.length <= rows && lines.length * size * 1.12 <= height) break;
    size -= 3;
  }
  ctx.font = `700 ${Math.max(11, size)}px ${font}`;
  const render = lines.length <= rows ? lines : [...lines.slice(0, rows - 1), lines[rows - 1] + '…'];
  render.forEach((row, i) => ctx.fillText(row, x, y + height / 2 + (i - (render.length - 1) / 2) * Math.max(11, size) * 1.12, width));
  ctx.restore();
}

function panelTitle(f: Frame, area: Box, font = 'sans-serif', align: 'center' | 'left' = 'left', size = 68, upright = true) {
  const { ctx, scene, theme, request, time } = f;
  const entrance = request.animatedText === false ? 1 : Math.max(0.18, ease(time / 0.55));
  ctx.save(); ctx.globalAlpha = entrance;
  if (upright) ctx.translate(0, (1 - entrance) * 15);
  text(ctx, scene.title, area.x + (align === 'center' ? area.w / 2 : 0), area.y, area.w, area.h, theme.ink, font, size, 2, align);
  ctx.restore();
}

function fit(base: Box, x: number, y: number, w: number, h: number): Box {
  return { x: base.x + x * base.w, y: base.y + y * base.h, w: w * base.w, h: h * base.h };
}

function zones(f: Frame): { title: Box; content: Box } {
  const a = f.area;
  if (!f.tall && f.dir.headline === 'side') {
    return { title: fit(a, 0, 0.08, 0.35, 0.78), content: fit(a, 0.4, 0.04, 0.6, 0.89) };
  }
  const titleHeight = f.tall ? 0.26 : 0.27;
  return f.dir.headline === 'bottom'
    ? { title: fit(a, 0, 0.76, 1, 0.22), content: fit(a, 0, 0.03, 1, 0.70) }
    : { title: fit(a, 0, 0, 1, titleHeight), content: fit(a, 0, titleHeight + 0.035, 1, 0.93 - titleHeight) };
}

function objects(f: Frame) {
  const list = f.dir.objects.slice(0, f.request.complexity === 'simple' ? 3 : 5).map(object => {
    const at = revealTime(object, f.cues, f.scene.duration);
    return { ...object, at, alpha: ease((f.time - at + 0.12) / 0.52) };
  });
  // A named subject anchors the first frame even when the later beats are timed to narration.
  return list.map((object, index) => ({ ...object, alpha: index === 0 ? Math.max(0.72, object.alpha) : object.alpha }));
}

function background(f: Frame) {
  const { ctx, w, h, theme, time, dir, seed } = f;
  ctx.fillStyle = theme.bg; ctx.fillRect(0, 0, w, h);
  const x = w * (0.22 + jitter(seed, 2) * 0.56), y = h * (0.19 + jitter(seed, 6) * 0.59);
  const glow = ctx.createRadialGradient(x, y, 0, x, y, Math.max(w, h) * 0.7);
  glow.addColorStop(0, mood[dir.palette] + (f.request.style === 'motion' || f.request.style === 'documentary' ? '3d' : '29'));
  glow.addColorStop(1, theme.bg + '00');
  ctx.fillStyle = glow; ctx.fillRect(0, 0, w, h);
  if (f.request.complexity === 'simple') return;
  const step = 28 + Math.floor(jitter(seed, 3) * 19);
  ctx.save(); ctx.globalAlpha = 0.11;
  if (dir.environment === 'grid' || dir.environment === 'paper' || dir.environment === 'archive') {
    for (let n = step; n < h; n += step) line(ctx, 0, n, w, n, theme.accent, 1);
    if (dir.environment !== 'paper') for (let n = step; n < w; n += step) line(ctx, n, 0, n, h, theme.accent, 1);
  } else {
    const count = f.request.complexity === 'detailed' ? 20 : 9;
    for (let n = 0; n < count; n++) {
      const x = (w * jitter(seed, n + 10) + time * (n % 3 + 2)) % w, y = h * jitter(seed, n + 35);
      disk(ctx, x, y, dir.environment === 'space' ? 2 + n % 2 : 6 + n % 12, theme.alt);
    }
  }
  ctx.restore();
}

function camera(f: Frame, area: Box, draw: () => void) {
  const { ctx, progress: t, dir, seed } = f;
  const energy = f.request.intensity === 'high' ? 1.45 : f.request.intensity === 'low' ? 0.6 : 1;
  const direction = jitter(seed, 7) > 0.5 ? 1 : -1;
  let x = 0, y = 0, zoom = 1, angle = 0;
  if (dir.camera === 'push') zoom = 1 + 0.065 * ease(t) * energy;
  if (dir.camera === 'pull') zoom = 1 + 0.065 * (1 - ease(t)) * energy;
  if (dir.camera === 'pan' || dir.camera === 'track') x = direction * (ease(t) - 0.5) * 0.07 * area.w * energy;
  if (dir.camera === 'track') y = (ease(t) - 0.5) * 0.03 * area.h;
  if (dir.camera === 'orbit') angle = direction * (ease(t) - 0.5) * 0.065 * energy;
  const cx = area.x + area.w / 2, cy = area.y + area.h / 2;
  ctx.save(); ctx.beginPath(); ctx.rect(area.x, area.y, area.w, area.h); ctx.clip();
  ctx.translate(cx + x, cy + y); ctx.rotate(angle); ctx.scale(zoom, zoom); ctx.translate(-cx, -cy);
  draw(); ctx.restore();
}

function slots(f: Frame, a: Box, count: number) {
  const wide = a.w >= a.h * 1.25;
  const primary = (n: number) => (n + 0.5) / count;
  return Array.from({ length: count }, (_, n) => {
    let x = wide ? primary(n) : 0.5, y = wide ? 0.5 : primary(n);
    const side = jitter(f.seed, 22) > 0.5 ? 1 : -1;
    if (f.dir.composition === 'split') {
      x = wide ? primary(n) : 0.5 + (n % 2 ? 0.13 : -0.13) * side;
      y = wide ? 0.5 + (n % 2 ? 0.14 : -0.14) * side : primary(n);
    }
    if (f.dir.composition === 'journey') {
      x = wide ? primary(n) : 0.5 + (primary(n) - 0.5) * 0.46 * side;
      y = wide ? 0.5 - (primary(n) - 0.5) * 0.37 * side : primary(n);
    }
    if (f.dir.composition === 'network' && count > 1) {
      const angle = (n - 1) / (count - 1) * Math.PI * 2 - Math.PI / 2;
      x = n ? 0.5 + Math.cos(angle) * (wide ? 0.31 : 0.27) : 0.5;
      y = n ? 0.53 + Math.sin(angle) * (wide ? 0.28 : 0.35) : 0.53;
    }
    if (f.dir.composition === 'hero' || f.dir.composition === 'stack') {
      const columns = wide ? Math.min(3, count) : Math.min(2, count);
      const rows = Math.ceil(count / columns);
      x = ((n % columns) + 0.5) / columns;
      y = (Math.floor(n / columns) + 0.5) / rows;
    }
    return { x: a.x + x * a.w, y: a.y + y * a.h };
  });
}

function filmObject(f: Frame, object: ReturnType<typeof objects>[number], x: number, y: number, size: number, n: number, outline = false) {
  const { ctx, theme, time } = f;
  if (object.alpha <= 0) return;
  ctx.save(); ctx.globalAlpha *= object.alpha;
  const lift = (1 - object.alpha) * 23;
  illustration(ctx, sceneObjectKind(object.label, object.kind), x, y - lift, size, n % 2 ? theme.alt : theme.accent,
    outline ? theme.alt : theme.bg, time + n * 0.25, outline);
  ctx.restore();
}

function chart(f: Frame, a: Box) {
  const { ctx, theme, scene } = f;
  if (scene.animation !== 'chart' || !scene.values.length || scene.values.length !== scene.labels.length) return false;
  const labels = scene.labels, values = scene.values;
  const highest = Math.max(0, ...values), lowest = Math.min(0, ...values), range = highest - lowest || 1;
  const column = a.w / values.length;
  const start = a.y + a.h * 0.16, stop = a.y + a.h * 0.70;
  const zero = start + (stop - start) * (highest / range);
  line(ctx, a.x, zero, a.x + a.w, zero, theme.ink, 1.3);
  values.forEach((value, n) => {
    const show = ease((f.progress - n * 0.075) * 4);
    const bar = (stop - start) * Math.abs(value) / range * show;
    const x = a.x + column * (n + 0.5);
    if (bar > 0.1) box(ctx, { x: x - column * 0.26, y: value >= 0 ? zero - bar : zero, w: column * 0.52, h: bar }, n % 2 ? theme.alt : theme.accent, 3);
    text(ctx, String(value), x, value >= 0 ? Math.max(a.y, zero - bar - 30) : Math.min(stop + 3, zero + bar), column - 6, 26, theme.ink, 'monospace', 20, 1, 'center');
    text(ctx, labels[n], x, a.y + a.h * 0.82, column - 8, a.h * 0.18, theme.ink, 'sans-serif', 18, 2, 'center');
  });
  return true;
}

function connected(f: Frame, a: Box, outline = false) {
  const { ctx, theme, scene } = f;
  const list = objects(f);
  const points = slots(f, fit(a, 0.045, 0.09, 0.91, 0.76), list.length);
  const first = scene.animation === 'orbit' || f.dir.composition === 'network';
  for (let n = 1; n < points.length; n++) {
    const from = points[first ? 0 : n - 1], to = points[n], t = list[n].alpha;
    if (t <= 0) continue;
    ctx.save(); ctx.globalAlpha = outline ? 0.82 : 0.62;
    if (scene.animation === 'map') ctx.setLineDash([8, 10]);
    const dx = (to.x - from.x) * t, dy = (to.y - from.y) * t;
    line(ctx, from.x, from.y, from.x + dx, from.y + dy, theme.accent, outline ? 2.5 : 3);
    if (!outline) {
      const movement = (f.time * 0.65) % 1;
      disk(ctx, from.x + dx * movement, from.y + dy * movement, 4, theme.alt);
    } else disk(ctx, from.x + dx, from.y + dy, 4, theme.alt);
    ctx.restore();
  }
  const size = Math.min(88, a.h * (a.w >= a.h ? 0.29 : 0.21), a.w * (a.w >= a.h ? 0.66 / list.length : 0.24));
  points.forEach((point, n) => {
    const { x, y } = point, node = list[n];
    if (!node.alpha) return;
    if (!outline) disk(ctx, x, y, size * 0.49, theme.surface);
    filmObject(f, node, x, y, size, n, outline);
    text(ctx, node.label, x, y + size * 0.43, Math.min(140, a.w / (a.w >= a.h ? Math.max(2, list.length) : 2) - 10), 37, theme.ink,
      outline ? 'serif' : 'sans-serif', outline ? 17 : 16, 2, 'center');
  });
}

function motion(f: Frame) {
  const { title, content } = zones(f);
  const { ctx, theme } = f;
  const target = fit(content, 0.02, 0.03, 0.96, 0.86);
  box(ctx, { x: title.x, y: title.y + title.h - 4, w: Math.min(title.w * 0.34, 180) * (0.7 + f.progress * 0.3), h: 4 }, theme.accent, 2);
  camera(f, content, () => { if (!chart(f, target)) connected(f, target); });
  panelTitle(f, title, 'sans-serif', f.dir.composition === 'hero' ? 'center' : 'left', 76);
}

function documentary(f: Frame) {
  const { ctx, theme, area: a, image, progress, scene } = f;
  const focal = fit(a, 0, 0.03, 1, 0.70);
  box(ctx, focal, theme.surface, 5);
  camera(f, focal, () => {
    if (image) cover(ctx, image, focal, 1.07 + progress * 0.11);
    else {
      [0.68, 0.79, 0.91].forEach((baseline, n) => {
        ctx.fillStyle = [theme.alt + '38', theme.accent + '45', theme.ink + '24'][n];
        ctx.beginPath(); ctx.moveTo(focal.x, focal.y + focal.h);
        for (let i = 0; i <= 8; i++) ctx.lineTo(focal.x + focal.w * i / 8, focal.y + focal.h * (baseline - 0.13 * jitter(f.seed + n, i + 50)));
        ctx.lineTo(focal.x + focal.w, focal.y + focal.h); ctx.fill();
      });
      const list = objects(f);
      const size = Math.min(focal.h * 0.64, focal.w * 0.38);
      const middle = focal.x + focal.w * (f.dir.composition === 'split' ? 0.67 : 0.5);
      filmObject(f, list[0], middle, focal.y + focal.h * 0.45, size, 0);
      list.slice(1).forEach((node, n) => {
        const x = focal.x + focal.w * (n + 0.58) / Math.max(2, list.length - 1);
        filmObject(f, node, x, focal.y + focal.h * 0.77, size * 0.43, n + 1);
        if (node.alpha) text(ctx, node.label, x, focal.y + focal.h * 0.88, focal.w / list.length, 24, theme.ink, 'serif', 17, 2, 'center');
      });
    }
  });
  const lower = fit(a, 0, 0.77, 1, 0.15);
  line(ctx, lower.x, lower.y - 8, lower.x + lower.w, lower.y - 8, theme.accent, 2);
  panelTitle(f, lower, 'serif', 'left', 53);
  text(ctx, f.dir.subject, a.x, a.y + a.h * 0.93, a.w, a.h * 0.06, theme.alt, 'sans-serif', 18, 1);
  // Wide framing, slow subject motion, and a deliberately separate lower third.
  if (scene.animation === 'timeline') line(ctx, a.x, a.y + a.h * 0.72, a.x + a.w * progress, a.y + a.h * 0.72, theme.accent, 3);
}

function infographic(f: Frame) {
  const { ctx, theme } = f;
  const { title, content } = zones(f);
  panelTitle(f, title, 'sans-serif', 'left', 60);
  box(ctx, content, theme.surface, 13);
  const plot = fit(content, 0.045, 0.04, 0.91, 0.92);
  if (chart(f, plot)) return;
  const list = objects(f);
  const vertical = plot.w < plot.h;
  const extent = (vertical ? plot.h : plot.w) / list.length;
  list.forEach((node, n) => {
    const x = vertical ? plot.x + 14 : plot.x + extent * n + 10;
    const y = vertical ? plot.y + extent * n + 8 : plot.y + plot.h * 0.25;
    ctx.save(); ctx.globalAlpha = Math.max(0.16, node.alpha);
    const slotW = vertical ? plot.w - 28 : extent - 20;
    const slotH = vertical ? extent - 12 : plot.h * 0.58;
    line(ctx, x, y + slotH, x + slotW * node.alpha, y + slotH, theme.accent, 3);
    const size = Math.min(50, slotH * 0.43, slotW * 0.47);
    filmObject(f, node, vertical ? x + size : x + slotW / 2, y + slotH * 0.34, size, n);
    text(ctx, node.label, vertical ? x + size * 1.8 : x + slotW / 2, vertical ? y + 2 : y + slotH * 0.57,
      vertical ? slotW - size * 1.8 : slotW, vertical ? slotH - 4 : slotH * 0.4, theme.ink, 'sans-serif', 21, 2, vertical ? 'left' : 'center');
    ctx.restore();
  });
}

function illustrated(f: Frame) {
  const { ctx, theme, image } = f;
  const { title, content } = zones(f);
  panelTitle(f, title, 'sans-serif', 'center', 66);
  const a = fit(content, 0.04, 0, 0.92, 0.92);
  camera(f, content, () => {
    if (image) cover(ctx, image, a, 1.08);
    for (let n = 0; n < 3; n++) {
      const y = a.y + a.h * (0.52 + n * 0.145);
      ctx.fillStyle = [theme.surface + 'ad', mood[f.dir.palette] + '68', theme.alt + '44'][n];
      ctx.beginPath(); ctx.moveTo(a.x, a.y + a.h);
      ctx.lineTo(a.x, y);
      ctx.bezierCurveTo(a.x + a.w * 0.29, y - 42, a.x + a.w * 0.53, y + 41, a.x + a.w, y - 12);
      ctx.lineTo(a.x + a.w, a.y + a.h); ctx.fill();
    }
    const list = objects(f);
    const points = slots(f, fit(a, 0.045, 0.05, 0.91, 0.83), list.length);
    const size = Math.min(125, a.w * 0.26, a.h * (a.w >= a.h ? 0.4 : 0.22));
    list.forEach((node, n) => {
      if (!node.alpha) return;
      const { x, y } = points[n];
      ctx.save(); ctx.translate(x, y); ctx.rotate(Math.sin(f.time * 0.75 + n) * 0.05);
      filmObject(f, node, 0, 0, size, n); ctx.restore();
      text(ctx, node.label, x, y + size * 0.45, Math.max(50, Math.min(a.w * 0.42, 155)), 38, theme.ink, 'sans-serif', 17, 2, 'center');
    });
  });
}

function whiteboard(f: Frame) {
  const { ctx, theme } = f;
  const { title, content } = zones(f);
  panelTitle(f, title, 'serif', 'left', 64);
  const t = ease(f.time / 1.1);
  line(ctx, title.x, title.y + title.h, title.x + Math.min(290, title.w * 0.85) * t, title.y + title.h - 4, theme.alt, 3);
  const target = fit(content, 0.06, 0, 0.88, 0.94);
  if (chart(f, target)) return;
  connected(f, target, true);
}

function prism(f: Frame, x: number, y: number, size: number, n: number, rotated: number) {
  const { ctx, theme, time } = f;
  const side = n % 2 ? theme.alt : theme.accent;
  const angle = time * 0.68 + rotated;
  const edge = size * (0.22 + Math.abs(Math.cos(angle)) * 0.19);
  const displacement = size * 0.23 * Math.sin(angle);
  const h = size * 0.38;
  const corners = [[x - edge, y], [x + displacement, y - h * 0.52], [x + edge, y], [x + displacement, y + h * 0.49]];
  const faces = [[0, 3, 4, 5], [3, 2, 6, 4], [0, 1, 2, 3]];
  const points = [...corners, [corners[3][0], corners[3][1] + h], [corners[0][0], corners[0][1] + h], [corners[2][0], corners[2][1] + h]];
  faces.forEach((corners, face) => {
    ctx.fillStyle = [side + '8a', side + 'bc', side][face];
    ctx.beginPath(); corners.forEach((p, i) => i ? ctx.lineTo(...points[p] as [number, number]) : ctx.moveTo(...points[p] as [number, number])); ctx.closePath(); ctx.fill();
  });
}

function spatial(f: Frame) {
  const { ctx, theme } = f;
  const { title, content: a } = zones(f);
  panelTitle(f, title, 'sans-serif', 'left', 64);
  const cx = a.x + a.w / 2, cy = a.y + a.h * 0.54;
  camera(f, a, () => {
    ctx.save(); ctx.globalAlpha = 0.34;
    for (let n = -5; n <= 5; n++) line(ctx, cx, a.y + a.h * 0.21, cx + n * a.w * 0.16, a.y + a.h, theme.accent, 1);
    for (let n = 0; n < 8; n++) { const y = a.y + a.h * (0.32 + n * n / 78); line(ctx, a.x, y, a.x + a.w, y, theme.accent, 1); }
    ctx.restore();
    const list = objects(f);
    const size = Math.min(a.w * 0.27, a.h * 0.40, 164);
    const spread = f.dir.composition === 'stack' ? 0.15 : 0.31;
    const positions = list.map((node, n) => {
      const angle = n * Math.PI * 2 / list.length + f.time * 0.5 + jitter(f.seed, 72);
      return { node, n, angle, x: cx + a.w * spread * Math.cos(angle), depth: Math.sin(angle) };
    }).sort((a, b) => a.depth - b.depth);
    positions.forEach(({ node, n, x, angle, depth }) => {
      if (!node.alpha) return;
      const y = cy + a.h * (0.20 * depth - 0.1);
      const scale = size * (0.82 + 0.18 * depth);
      ctx.save(); ctx.globalAlpha = node.alpha;
      prism(f, x, y, scale, n, angle);
      filmObject(f, node, x, y - scale * 0.32, scale * 0.48, n);
      text(ctx, node.label, x, y + scale * 0.52, Math.min(132, a.w * 0.24), 30, theme.ink, 'monospace', 15, 2, 'center');
      ctx.restore();
    });
  });
}

function editorial(f: Frame) {
  const { ctx, theme, area: a, image } = f;
  const portrait = f.tall || a.w < 710;
  const reversed = jitter(f.seed, 94) > 0.52;
  const art = portrait ? fit(a, 0, 0.34, 1, 0.49) : fit(a, reversed ? 0 : 0.51, 0.08, 0.49, 0.84);
  const copy = portrait ? fit(a, 0, 0.07, 1, 0.23) : fit(a, reversed ? 0.55 : 0, 0.1, 0.45, 0.57);
  const badge = portrait ? fit(a, 0.02, 0.85, 0.96, 0.12) : fit(a, reversed ? 0.55 : 0, 0.72, 0.45, 0.19);
  line(ctx, a.x, a.y + 4, a.x + a.w, a.y + 4, theme.ink, 3);
  box(ctx, art, theme.surface, 2);
  camera(f, art, () => {
    if (image) cover(ctx, image, art, 1.07);
    else {
      const list = objects(f);
      const center = art.x + art.w / 2;
      box(ctx, fit(art, 0.09, 0.13, 0.82, 0.73), mood[f.dir.palette] + '72', 2);
      filmObject(f, list[0], center, art.y + art.h * 0.47, Math.min(art.w * 0.71, art.h * 0.8), 0);
      list.slice(1).forEach((node, n) => {
        const x = art.x + art.w * (n + 0.65) / Math.max(2, list.length - 1);
        filmObject(f, node, x, art.y + art.h * 0.83, Math.min(art.w * 0.19, art.h * 0.24), n + 1);
      });
    }
  });
  panelTitle(f, copy, 'serif', 'left', 80);
  line(ctx, badge.x, badge.y, badge.x + badge.w * (0.49 + f.progress * 0.51), badge.y, theme.accent, 5);
  const item = objects(f).filter(object => object.alpha > 0.8).at(-1);
  text(ctx, item?.label || f.dir.subject, badge.x, badge.y + 8, badge.w, badge.h - 8, theme.accent, 'serif', 29, 2);
}

function referenceCards(f: Frame, row: Box, count: number, portrait: boolean) {
  const composition = f.dir.composition;
  const variation = jitter(f.seed, 90);
  if (composition === 'hero' && count < 4) {
    return Array.from({ length: count }, (_, n) => n === 0
      ? fit(row, 0.19, 0.02, 0.62, count === 1 ? 0.93 : 0.59)
      : fit(row, count === 2 ? 0.25 : 0.04 + (n - 1) * 0.50, 0.69, count === 2 ? 0.50 : 0.44, 0.28));
  }
  if (portrait && count < 4 && (composition === 'stack' || composition === 'sequence' || composition === 'split' && variation < 0.37)) {
    return Array.from({ length: count }, (_, n) => fit(row, 0.09 + n % 2 * 0.07, (n + 0.10) / count, 0.75, 0.76 / count));
  }
  if (portrait && count < 4 && (composition === 'journey' || composition === 'network' || variation > 0.5)) {
    const lead = variation > 0.7 ? 0 : 1;
    return Array.from({ length: count }, (_, n) => fit(row, (n + lead) % 2 ? 0.41 : 0.04, (n + 0.18) / count, 0.53, 0.79 / count));
  }
  const columns = Math.min(portrait ? 2 : 3, count);
  const rows = Math.ceil(count / columns);
  return Array.from({ length: count }, (_, n) => fit(row, (n % columns + 0.135) / columns, (Math.floor(n / columns) + 0.14) / rows, 0.73 / columns, 0.72 / rows));
}

function reference(f: Frame) {
  const { ctx, theme, area: a, image } = f;
  const { title, content } = zones(f);
  panelTitle(f, title, 'sans-serif', 'center', 88);
  const list = objects(f);
  const portrait = content.w <= content.h * 1.25;
  const row = fit(content, 0.035, 0.04, 0.93, 0.86);
  camera(f, content, () => {
    if (image) { ctx.save(); ctx.globalAlpha = 0.55; cover(ctx, image, row, 1.1); ctx.restore(); }
    const cards = referenceCards(f, row, list.length, portrait);
    const flip = jitter(f.seed, 85) > 0.5 ? -1 : 1;
    if (['network', 'journey'].includes(f.dir.composition)) {
      for (let n = 1; n < cards.length; n++) {
        const from = cards[f.dir.composition === 'network' ? 0 : n - 1], to = cards[n];
        const x = from.x + from.w / 2, y = from.y + from.h / 2, t = list[n].alpha;
        line(ctx, x, y, x + (to.x + to.w / 2 - x) * t, y + (to.y + to.h / 2 - y) * t, theme.accent + 'a0', 4);
      }
    }
    list.forEach((node, n) => {
      if (!node.alpha) return;
      const { x, y, w, h } = cards[n];
      const move = (1 - node.alpha) * 45 * flip;
      const primary = n === list.filter(item => item.alpha >= 0.7).length - 1;
      const horizontal = w > h * 1.8;
      ctx.save(); ctx.translate(x + w / 2 + move, y + h / 2); ctx.rotate(flip * (jitter(f.seed, n + 120) - 0.5) * (primary ? 0.14 : 0.085));
      if (f.request.intensity === 'high' && node.alpha < 0.85) {
        ctx.globalAlpha = node.alpha * 0.16;
        box(ctx, { x: -w / 2 + move * 0.45, y: -h / 2, w, h }, theme.alt, 16);
      }
      ctx.globalAlpha = node.alpha;
      box(ctx, { x: -w / 2 + 5, y: -h / 2 + 8, w, h }, theme.ink + '35', 16);
      box(ctx, { x: -w / 2, y: -h / 2, w, h }, primary ? mood[f.dir.palette] : theme.surface, 16);
      filmObject(f, node, horizontal ? -w * 0.28 : 0, horizontal ? 0 : -h * 0.11, Math.min(w * 0.8, h * 0.69, 138), n);
      text(ctx, node.label, horizontal ? -w * 0.11 : 0, horizontal ? -h / 2 : h * 0.18,
        horizontal ? w * 0.57 : w - 14, horizontal ? h : h * 0.28, theme.ink, 'sans-serif', 25, 2, horizontal ? 'left' : 'center');
      ctx.restore();
    });
  });
  const markerW = Math.min(a.w * 0.24, 190) * ease(f.time / 0.6);
  line(ctx, a.x + a.w / 2 - markerW / 2, title.y + title.h, a.x + a.w / 2 + markerW / 2, title.y + title.h - 4, theme.accent, 6);
}

function bubble(f: Frame, value: string, x: number, y: number, width: number) {
  const { ctx, theme } = f;
  const b = { x: x - width / 2, y, w: width, h: 39 };
  box(ctx, { ...b, x: b.x + 2, y: y + 4 }, theme.ink + '45', 11);
  box(ctx, b, theme.surface, 10);
  ctx.fillStyle = theme.surface; ctx.beginPath(); ctx.moveTo(x - 7, y + 37); ctx.lineTo(x + 9, y + 37);
  ctx.lineTo(x + 5, y + 46); ctx.closePath(); ctx.fill();
  text(ctx, value, x, y, width - 13, 39, theme.ink, 'sans-serif', 15, 2, 'center');
}

function characterStage(f: Frame, rig: 'stickman' | 'character') {
  const { ctx, theme, time } = f;
  const stick = rig === 'stickman';
  const { title, content } = zones(f);
  panelTitle(f, title, stick ? 'serif' : 'sans-serif', stick ? 'left' : 'center', stick ? 63 : 72);
  const stage = fit(content, 0.015, 0.015, 0.97, 0.91);
  box(ctx, stage, theme.surface, stick ? 5 : 21);
  camera(f, stage, () => {
    const ground = stage.y + stage.h * 0.85;
    const adultScale = Math.min(stage.h / (f.dir.composition === 'hero' ? 205 : 235), stage.w / (f.tall ? 266 : 330), 2.85);
    if (stick) {
      for (let y = stage.y + 15; y < ground; y += 23) line(ctx, stage.x + 6, y, stage.x + stage.w - 6, y, '#bc9b682c', 1);
      line(ctx, stage.x + stage.w * 0.12, stage.y, stage.x + stage.w * 0.12, ground, '#c36c583d', 1.5);
    } else {
      const depth = ctx.createLinearGradient(stage.x, stage.y, stage.x, ground);
      depth.addColorStop(0, '#98c9d0'); depth.addColorStop(1, '#e0eed6');
      ctx.fillStyle = depth; ctx.fillRect(stage.x, stage.y, stage.w, ground - stage.y);
      for (let n = 0; n < 5; n++) {
        const x = stage.x + stage.w * (n + 0.5) / 5 + Math.sin(time * 0.54 + n) * 5;
        box(ctx, { x, y: stage.y + stage.h * (0.12 + n % 2 * 0.08), w: stage.w * 0.09, h: stage.h * 0.44 }, '#ffffff36', 17);
      }
      box(ctx, { x: stage.x, y: ground, w: stage.w, h: stage.y + stage.h - ground }, '#d6a374');
    }
    line(ctx, stage.x + 6, ground, stage.x + stage.w - 6, ground, stick ? '#4a3f32' : '#99674e', stick ? 2 : 4);
    const props = objects(f);
    const propSize = Math.min(stage.w * 0.27, stage.h * 0.34, 149);
    const focusX = stage.x + stage.w * 0.50;
    const focusY = stage.y + stage.h * (f.tall ? 0.25 : 0.32);
    const cast = (f.dir.characters?.length ? f.dir.characters : defaultCharacterDirection(f.scene)).slice(0, 2);
    const acts = cast.map(actor => activeCharacterBeat(actor, f.time, beat => revealTime(beat, f.cues, f.scene.duration)));
    const handOff = acts.find(entry => entry.beat.action === 'hand-off');
    const first = props[0];
    if (first) {
      const transfer = handOff ? ease((time - handOff.at) / 1.1) : 0;
      const x = focusX + (handOff ? (transfer - 0.5) * stage.w * 0.38 : 0);
      const y = focusY + (handOff ? Math.sin(Math.PI * transfer) * -stage.h * 0.1 : 0);
      filmObject(f, first, x, y - 4, propSize, 0, stick);
      text(ctx, first.label, x, y + propSize * 0.44, Math.min(stage.w * 0.42, 168), 28, theme.ink, stick ? 'serif' : 'sans-serif', 17, 2, 'center');
    }
    props.slice(1, 4).forEach((prop, index) => {
      if (prop.alpha <= 0.1) return;
      const x = stage.x + (0.13 + index * 0.36) * stage.w;
      filmObject(f, prop, x, stage.y + stage.h * 0.10, Math.min(propSize * 0.46, 49), index + 1, stick);
    });
    const poses = cast.map((actor, n) => {
      const wanted = actor.position === 'left' ? 0.20 : actor.position === 'right' ? 0.80 : 0.50;
      const collides = cast.length > 1 && (actor.position === cast[1 - n].position || cast.some(item => item.position === 'center'));
      const fraction = collides ? (n ? 0.79 : 0.21) : wanted;
      const { beat, at } = acts[n];
      const face = fraction > 0.5 ? -1 : 1;
      const walk = beat.action === 'walk' ? (actorProgress(time, at) - 0.5) * stage.w * 0.10 * face : 0;
      const x = stage.x + stage.w * fraction + walk;
      const scale = actor.role === 'learner' ? adultScale * 0.89 : adultScale;
      return { actor, beat, at, x, face, scale };
    });
    for (const pose of poses) {
      const identity = characterIdentity(f.request.seed ?? 0, pose.actor.role, f.request.characterStyle);
      drawCharacter(ctx, identity, rig, pose.beat, pose.x, ground, pose.scale, pose.face, time, time - pose.at);
    }
    for (const pose of poses) {
      if (!pose.beat.bubble || time - pose.at > 4) continue;
      const w = Math.min(stage.w * 0.37, 175);
      const x = Math.max(stage.x + w / 2 + 4, Math.min(stage.x + stage.w - w / 2 - 4, pose.x));
      bubble(f, pose.beat.bubble, x, Math.max(stage.y + 15, ground - 145 * pose.scale - 48), w);
    }
  });
}

function whiteboardStory(f: Frame) {
  const { ctx, theme, progress } = f;
  const { title, content } = zones(f);
  panelTitle(f, title, 'cursive', 'center', 64);
  const paper = fit(content, 0.025, 0.015, 0.95, 0.91);
  box(ctx, paper, '#dcd8ca', 9);
  box(ctx, { ...paper, y: paper.y - 3 }, theme.surface, 8);
  const list = objects(f), points = slots(f, fit(paper, 0.10, 0.14, 0.80, 0.67), list.length);
  const size = Math.min(106, paper.h * (f.tall ? 0.27 : 0.31), paper.w * 0.67 / Math.max(list.length, 2));
  const plot = fit(paper, 0.09, 0.08, 0.82, 0.80);
  if (chart(f, plot)) return;
  list.forEach((node, n) => {
    const point = points[n], draw = Math.max(0, ease((f.time - node.at + (n === 0 ? 0.28 : 0)) / 0.98));
    if (n > 0 && draw > 0) {
      const prior = points[n - 1];
      line(ctx, prior.x, prior.y, prior.x + (point.x - prior.x) * draw, prior.y + (point.y - prior.y) * draw, theme.accent, 2.5);
    }
    const y = point.y - size / 2;
    ctx.save();
    ctx.beginPath(); ctx.rect(point.x - size / 2, y, size * draw, size); ctx.clip();
    illustration(ctx, sceneObjectKind(node.label, node.kind), point.x, point.y, size, theme.ink, theme.accent, f.time, true);
    ctx.restore();
    if (draw > 0.82) text(ctx, node.label, point.x, y + size + 7,
      Math.min(paper.w / Math.min(3, list.length) - 4, 146), 34, theme.alt, 'cursive', 19, 2, 'center');
    if (draw > 0 && draw < 0.98) {
      const tipX = point.x - size / 2 + size * draw, tipY = point.y + Math.sin(draw * Math.PI * 3) * size * 0.28;
      line(ctx, tipX, tipY, tipX + 17, tipY + 15, theme.ink, 5);
      disk(ctx, tipX, tipY, 3.1, theme.alt);
    }
  });
  line(ctx, paper.x + 22, paper.y + paper.h - 13, paper.x + paper.w * (0.10 + 0.84 * progress), paper.y + paper.h - 13, theme.alt, 2);
}

function cinematic(f: Frame) {
  const { ctx, theme, time, image, area } = f;
  const stage = fit(area, 0, 0.02, 1, 0.76);
  const stripe = ctx.createLinearGradient(stage.x, stage.y, stage.x, stage.y + stage.h);
  stripe.addColorStop(0, '#1b2745'); stripe.addColorStop(0.60, '#634f54'); stripe.addColorStop(1, '#293c51');
  ctx.fillStyle = stripe; ctx.fillRect(stage.x, stage.y, stage.w, stage.h);
  camera(f, stage, () => {
    if (image) cover(ctx, image, stage, 1.13 + 0.05 * ease(f.progress));
    else {
      for (let depth = 0; depth < 3; depth++) {
        ctx.fillStyle = ['#c08f7838', '#40516bd2', '#23394be6'][depth];
        const y = stage.y + stage.h * (0.57 + depth * 0.12);
        ctx.beginPath(); ctx.moveTo(stage.x - 16, stage.y + stage.h + 9);
        for (let step = 0; step <= 9; step++) {
          const x = stage.x - 20 + step * (stage.w + 40) / 9 + (time - 2) * (depth + 1) * 2.2;
          ctx.lineTo(x, y - stage.h * jitter(f.seed + depth, step + 84) * 0.16);
        }
        ctx.lineTo(stage.x + stage.w + 15, stage.y + stage.h + 9); ctx.closePath(); ctx.fill();
      }
    }
    const list = objects(f);
    const point = f.dir.composition === 'split' ? 0.64 : f.dir.composition === 'journey' ? 0.32 + ease(f.progress) * 0.30 : 0.50;
    const focal = { x: stage.x + stage.w * point, y: stage.y + stage.h * 0.47 };
    const radius = Math.min(stage.w * 0.38, stage.h * 0.47);
    const light = ctx.createRadialGradient(focal.x, focal.y, 1, focal.x, focal.y, radius + 20);
    light.addColorStop(0, '#f1bb6e55'); light.addColorStop(1, '#f1bb6e00');
    ctx.fillStyle = light; ctx.fillRect(stage.x, stage.y, stage.w, stage.h);
    filmObject(f, list[0], focal.x, focal.y, radius * 1.7, 0);
    list.slice(1).forEach((object, index) => {
      const x = stage.x + (index + 0.5) / Math.max(2, list.length - 1) * stage.w;
      const y = stage.y + stage.h * 0.78;
      filmObject(f, object, x, y, radius * 0.58, index + 1);
      if (object.alpha > 0.55) text(ctx, object.label, x, y + radius * 0.24, stage.w / Math.max(2, list.length) - 8, 30, theme.ink, 'serif', 17, 2, 'center');
    });
  });
  box(ctx, fit(area, 0, 0, 1, 0.02), '#0a101d');
  box(ctx, fit(area, 0, 0.77, 1, 0.014), theme.accent);
  const lower = fit(area, 0.035, 0.81, 0.92, 0.17);
  panelTitle(f, lower, 'serif', 'left', 56);
}

function educational(f: Frame) {
  const { ctx, theme, dir } = f;
  const { title, content } = zones(f);
  box(ctx, { ...title, w: title.w * 0.99 }, '#fcffff', 10);
  panelTitle(f, { ...title, x: title.x + 10, w: title.w - 20 }, 'sans-serif', 'left', 63);
  const stage = fit(content, 0.035, 0.05, 0.93, 0.87);
  const list = objects(f);
  if (chart(f, stage)) return;
  const points = slots(f, fit(stage, 0.12, 0.12, 0.76, 0.68), list.length);
  const size = Math.min(94, stage.h * (f.tall ? 0.22 : 0.37), stage.w * 0.25);
  for (let n = 1; n < points.length; n++) {
    const from = points[dir.composition === 'network' ? 0 : n - 1], to = points[n], t = list[n].alpha;
    if (t === 0) continue;
    line(ctx, from.x, from.y, from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, n % 2 ? theme.alt : theme.accent, 8);
    const moving = (f.time * 0.7) % 1;
    disk(ctx, from.x + (to.x - from.x) * t * moving, from.y + (to.y - from.y) * t * moving, 5, theme.ink);
  }
  list.forEach((node, n) => {
    if (!node.alpha) return;
    const { x, y } = points[n];
    disk(ctx, x, y, size * 0.57, theme.surface);
    filmObject(f, node, x, y, size, n);
    text(ctx, node.label, x, y + size * 0.57, Math.min(138, stage.w * 0.34), 34, theme.ink, 'sans-serif', 20, 2, 'center');
  });
  text(ctx, dir.subject, stage.x, stage.y + stage.h, stage.w, 28, theme.accent, 'monospace', 15, 1);
}

const renderers = { motion, documentary, infographic, illustrated, whiteboard, '3d': spatial, editorial, reference,
  stickman: (frame: Frame) => characterStage(frame, 'stickman'), character: (frame: Frame) => characterStage(frame, 'character'),
  'whiteboard-story': whiteboardStory, cinematic, educational };


function transition(f: Frame, incoming: Scene['transition']) {
  const t = f.progress * f.scene.duration, rest = f.scene.duration - t;
  const window = Math.min(0.36, f.scene.duration * 0.12);
  const enter = f.shot > 0 && t < window;
  const exit = rest < window;
  if (!enter && !exit) return;
  const kind = enter ? incoming : f.scene.transition;
  if (kind === 'match') return; // A clean match cut keeps both subjects on-screen.
  const weight = enter ? 1 - ease(t / window) : ease(1 - rest / window);
  const { ctx, w, h, theme } = f;
  ctx.save(); ctx.globalAlpha = weight * 0.78;
  if (kind === 'wipe' || kind === 'slide') {
    const band = w * weight * (kind === 'slide' ? 0.38 : 0.77);
    const left = enter ? w - band : 0;
    ctx.fillStyle = theme.accent; ctx.fillRect(left, 0, band, h);
  } else if (kind === 'zoom') {
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 9 + weight * 29;
    ctx.strokeRect(0, 0, w, h);
  } else {
    ctx.fillStyle = theme.bg; ctx.fillRect(0, 0, w, h);
  }
  ctx.restore();
}

export function drawVideoFrame(ctx: Canvas, scene: Scene, request: ResolvedVideoRequest, time: number, width: number, height: number,
  shot = 0, cues: Cue[] = [], image?: Image, incoming: Scene['transition'] = 'match') {
  const unit = Math.min(width, height) / 600, w = width / unit, h = height / unit;
  const seed = Math.imul((request.seed ?? 0) ^ (shot + 1), 0xc2b2ae35);
  const speechSubs = request.narrationEnabled !== false && request.subtitles;
  const pad = 30;
  const area = { x: pad, y: pad, w: w - pad * 2, h: h - (speechSubs ? 118 : 76) };
  const direction = sceneDirection(scene, seed >>> 0);
  const style = request.creative ? direction.renderStyle ?? request.style : request.style;
  const frame: Frame = { ctx, request: { ...request, style }, scene, dir: direction, theme: { ...themes[style], ...(request.accentColor ? { accent: request.accentColor } : {}) }, area,
    progress: clamp(time / scene.duration), seed, time, image, cues, w, h, tall: w < h, shot };
  ctx.resetTransform(); ctx.scale(unit, unit); ctx.globalAlpha = 1;
  background(frame);
  if (image && !['documentary', 'illustrated', 'editorial', 'reference', 'cinematic'].includes(style)) {
    ctx.save(); ctx.globalAlpha = 0.21; cover(ctx, image, area, 1.05 + frame.progress * 0.12); ctx.restore();
  }
  renderers[style](frame);
  transition(frame, incoming);
  const active = speechSubs && cues.find(cue => time >= cue.start && time < cue.end);
  if (active) {
    const caption = { x: w * 0.12, y: h - 78, w: w * 0.76, h: 46 };
    const subtitleStyle = request.subtitleStyle ?? 'boxed';
    if (subtitleStyle !== 'minimal') box(ctx, caption, subtitleStyle === 'high-contrast' ? '#000000' : '#13151de8', 8);
    if (subtitleStyle === 'minimal') { ctx.save(); ctx.shadowColor = '#000000'; ctx.shadowBlur = 6; }
    const lines = active.text.split('\n');
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${subtitleStyle === 'high-contrast' ? 21 : 19}px sans-serif`;
    ctx.fillStyle = subtitleStyle === 'high-contrast' ? '#fff5b8' : '#ffffff';
    lines.forEach((line, index) => ctx.fillText(line, w / 2,
      caption.y + caption.h / 2 + (index - (lines.length - 1) / 2) * 21, caption.w - 22));
    ctx.restore();
    if (subtitleStyle === 'minimal') ctx.restore();
  }
  if (request.references && scene.references.length) {
    text(ctx, 'Sources ' + scene.references.map(ref => '[' + ref + ']').join(' '), pad, h - 26, w - 2 * pad, 18, frame.theme.ink, 'monospace', 13, 1);
  }
}

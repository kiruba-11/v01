import { createCanvas, type Canvas as CanvasSurface, type Image } from '@napi-rs/canvas';
import { createLogger } from '../utils/logger.js';
import type { VideoVoiceTrack } from './studioKokoro.js';
import type { Cue } from './studioAudio.js';
import type { Scene, VideoDirection, ResolvedVideoRequest } from './studioMediaTypes.js';
import { selectCompatibleStyle, stylePack, type SceneCapability, type StylePack } from './studioStyleRegistry.js';
import { drawVideoDiagram } from './studioVideoDiagram.js';
import { resolveStudioGlyph, type StudioGlyph } from './studioVideoIcons.js';
import { videoSafeLayout } from './studioVideoLayout.js';
import { trackVideoElement } from './studioVideoLint.js';
import { chartMatchesNarration, normalizeVideoScene, type VideoScene } from './studioVideoScene.js';
import { blendVideoColor, drawFittedText, drawStudioCaption, videoInk } from './studioVideoTypography.js';
import { box, clamp, disk, ease, line, sceneDirection, type Canvas } from './studioVisualAssets.js';

const logger = createLogger('studio-video-style');

export type PreparedVideoScene = {
  graph: VideoScene; glyphs: StudioGlyph[]; direction: VideoDirection; pack: StylePack; seed: number;
  flatIsometric?: boolean;
  fallback: ReturnType<typeof selectCompatibleStyle> | null;
};

export function prepareVideoScene(scene: Scene, request: ResolvedVideoRequest, shot = 0, native = false, warn = false): PreparedVideoScene {
  const seed = Math.imul((request.seed ?? 0) ^ (shot + 1), 0xc2b2ae35);
  const direction = sceneDirection(scene, seed >>> 0);
  const requested = request.creative ? direction.renderStyle ?? request.style : request.style;
  const graph = normalizeVideoScene(scene, direction);
  if (graph.chart && requested === 'infographic' && !native && request.narrationEnabled &&
      !chartMatchesNarration(scene.labels, scene.values, scene.turns.map(turn => turn.text).join(' '))) {
    if (warn) logger.warn('Infographic data did not match the narration; using a diagram', { scene: shot + 1 });
    delete graph.chart;
  }
  const needs: SceneCapability[] = [];
  if (graph.chart) needs.push('chart');
  if (direction.characters?.length) needs.push('characters');
  if (graph.requires_3d) needs.push('3d');
  const fallback = native ? null : selectCompatibleStyle(requested, needs);
  if (warn && fallback?.unsupported.length) logger.warn('Scene style capability fallback', {
    scene: shot + 1, requested, selected: fallback.id, missing: fallback.unsupported, unresolved: fallback.unresolved,
  });
  return { graph, glyphs: graph.nodes.map((node, index) => resolveStudioGlyph(node.icon_query, index)), direction, pack: stylePack(fallback?.id ?? requested, request), seed, fallback };
}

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

const gestureStopWords = new Set(['the', 'and', 'with', 'from', 'into', 'that', 'this', 'icon']);

export function discussedObject(objects: readonly { label: string; icon_description?: string; mention?: string; at: number }[],
  cues: readonly Cue[], time: number) {
  const cue = cues.find(item => time >= item.start && time < item.end);
  const heard = new Set(words(cue?.text ?? '').split(' '));
  let index = -1, best = 0;
  let start = 0;
  objects.forEach((object, candidate) => {
    if (object.at > time) return;
    const terms = new Set(words([object.mention, object.label, object.icon_description].filter(Boolean).join(' ')).split(' '));
    const score = [...terms].filter(term => term.length >= 3 && !gestureStopWords.has(term) && heard.has(term)).length;
    if (score > best || (score === best && (index === -1 || object.at >= objects[index].at))) {
      index = candidate;
      best = score;
      start = score && cue ? Math.max(object.at, cue.start) : object.at;
    }
  });
  return { index, start };
}

export function videoPoseTime(time: number, animateOnTwos = false, fps = 24) {
  return animateOnTwos ? Math.floor(time * fps / 2 + 1e-8) * 2 / fps : time;
}

const filmSurfaces = new WeakMap<Canvas, CanvasSurface>();

function backdrop(ctx: Canvas, pack: StylePack, direction: VideoDirection, w: number, h: number, seed: number, time: number, letterbox?: boolean) {
  const palette = pack.tokens.palette;
  const spec = pack.background;
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, w, h);
  if (pack.id === 'cinematic' || pack.id === 'documentary') {
    const documentary = pack.id === 'documentary';
    let surface = filmSurfaces.get(ctx);
    const width = Math.ceil(w / 4), height = Math.ceil(h / 4);
    if (!surface || surface.width !== width || surface.height !== height) {
      surface = createCanvas(width, height);
      filmSurfaces.set(ctx, surface);
    }
    const backdrop = surface.getContext('2d');
    backdrop.setTransform(width / w, 0, 0, height / h, 0, 0);
    backdrop.fillStyle = palette.bg; backdrop.fillRect(0, 0, w, h);
    const centerX = w * (0.59 + 0.09 * Math.sin(time * (documentary ? 0.17 : 0.28)));
    const centerY = h * 0.43;
    for (let layer = 0; layer < 3; layer++) {
      const gradient = backdrop.createRadialGradient(centerX + layer * w * 0.045 * Math.sin(time * 0.22), centerY, 0,
        centerX, centerY, Math.max(w, h) * (0.41 - layer * 0.067));
      gradient.addColorStop(0, blendVideoColor(palette.bg, palette.accent, documentary ? 0.055 : 0.09 + layer * 0.016) + 'b0');
      gradient.addColorStop(1, palette.bg + '00');
      backdrop.fillStyle = gradient; backdrop.fillRect(0, 0, w, h);
    }
    const vignette = backdrop.createRadialGradient(w / 2, h / 2, h * 0.26, w / 2, h / 2, Math.hypot(w, h) / 2);
    vignette.addColorStop(0, '#00000000'); vignette.addColorStop(1, '#00000070');
    backdrop.fillStyle = vignette; backdrop.fillRect(0, 0, w, h);
    ctx.drawImage(surface, 0, 0, w, h);
    if (!documentary) {
      for (let index = 0; index < 18; index++) {
        const x = w * (0.08 + jitter(seed, index + 23) * 0.84) + 4 * Math.sin(time * 0.42 + index);
        const y = h * (0.07 + jitter(seed, index + 73) * 0.84);
        const radius = 3 + jitter(seed, index + 115) * 6;
        disk(ctx, x, y, radius, blendVideoColor(palette.bg, palette.accent, 0.24));
      }
      ctx.fillStyle = palette.ink + '22';
      const grain = Math.imul(seed, Math.floor(time * 8) + 1);
      for (let point = 0; point < 96; point++) ctx.fillRect(jitter(grain, point) * w, jitter(grain, point + 98) * h, 1, 1);
    }
    if (letterbox ?? documentary) {
      ctx.fillStyle = '#06080c'; ctx.fillRect(0, 0, w, h * 0.049);
      ctx.fillRect(0, h * 0.951, w, h * 0.049);
    }
    return;
  }
  if (pack.id === 'illustrated') {
    for (let layer = 0; layer < 3; layer++) {
      const fill = blendVideoColor(palette.bg, palette.accent, (layer + 1) * 0.085);
      const drift = Math.sin(time * (0.12 + layer * 0.06)) * w * (layer + 1) * 0.014;
      ctx.fillStyle = fill;
      ctx.beginPath(); ctx.moveTo(0, h);
      for (let x = 0; x <= w + 20; x += 20) ctx.lineTo(x,
        h * (0.59 + layer * 0.115) + Math.sin((x + drift) / w * (8 + layer) + layer * 1.6) * h * 0.055);
      ctx.lineTo(w, h); ctx.closePath(); ctx.fill();
    }
    for (let cloud = 0; cloud < 5; cloud++) {
      const x = ((0.46 + cloud * 0.127 + time * 0.008) % 1) * w;
      const y = h * (0.083 + (cloud % 2) * 0.035);
      const fill = blendVideoColor(palette.bg, palette.surface, 0.73);
      for (let puff = 0; puff < 3; puff++) disk(ctx, x + puff * 12, y - (puff % 2) * 5, 8, fill);
    }
    for (let blade = 0; blade < 32; blade++) {
      const x = (blade + 0.5) * w / 32;
      const y = h * (0.924 + jitter(seed, blade) * 0.029);
      line(ctx, x, y, x + 3 + Math.sin(time * 1.3 + blade) * 4, y - 7,
        blendVideoColor(palette.bg, palette.accent, 0.36), 1.7);
    }
    return;
  }
  const pattern = spec.pattern === 'scene'
    ? direction.environment === 'paper' ? 'ruled' : direction.environment === 'grid' || pack.layoutTemplates.panel === 'grid' ? 'grid' : 'plain'
    : spec.pattern;
  if (pattern === 'plain') return;
  const gap = spec.spacing + Math.floor(jitter(seed, 3) * spec.spacingVariation);
  ctx.save(); ctx.globalAlpha = spec.opacity * 0.5;
  // This is the background layer. Foreground cards and text use opaque surfaces.
  for (let y = gap; y < h; y += gap) line(ctx, 0, y, w, y, spec.grid, 1);
  if (pattern === 'grid') for (let x = gap; x < w; x += gap) line(ctx, x, 0, x, h, spec.grid, 1);
  ctx.restore();
}

function transition(ctx: Canvas, scene: Scene, request: ResolvedVideoRequest, pack: StylePack,
  incoming: Scene['transition'], shot: number, time: number, w: number, h: number) {
  const window = Math.min(pack.transitions.seconds, scene.duration * 0.12);
  const enter = shot > 0 && time < window;
  const exit = scene.duration - time < window;
  if (pack.motionPreset === 'off' || !enter && !exit) return;
  const kind = request.transitionStyle ?? (pack.board === 'story' ? 'wipe' : pack.transitions.kind === 'scene' ? (enter ? incoming : scene.transition) : pack.transitions.kind);
  if (kind === 'match') return;
  const weight = enter ? 1 - ease(time / window) : ease(1 - (scene.duration - time) / window);
  const palette = pack.tokens.palette;
  ctx.save(); ctx.globalAlpha = weight * pack.transitions.opacity;
  if (kind === 'wipe' || kind === 'slide') {
    const width = w * weight * (kind === 'slide' ? 0.38 : 0.77);
    ctx.fillStyle = pack.board === 'story' ? palette.bg : palette.accent;
    ctx.fillRect(enter ? w - width : 0, 0, width, h);
  } else if (kind === 'zoom') {
    ctx.strokeStyle = palette.accent; ctx.lineWidth = 9 + weight * 29; ctx.strokeRect(0, 0, w, h);
  } else {
    ctx.fillStyle = palette.bg; ctx.fillRect(0, 0, w, h);
  }
  ctx.restore();
}

function drawTitle(ctx: Canvas, label: string, pack: StylePack, w: number, h: number, time: number, animated: boolean, lowerThird = false) {
  const safe = videoSafeLayout(w, h).title;
  const title = lowerThird ? { ...safe, y: h * 0.685, h: h * 0.115 } : safe;
  const { fonts, palette, stroke } = pack.tokens;
  const size = Math.max(h * 0.051, Math.min(fonts.titleSize, h * (lowerThird ? 0.053 : 0.065)));
  const fill = lowerThird ? blendVideoColor(palette.bg, palette.surface, 0.78) : palette.bg;
  const ink = videoInk(palette.ink, fill, 3);
  box(ctx, title, fill, lowerThird ? 9 : 5);
  ctx.save();
  const wipe = pack.board === 'drawing' ? 0.72 : pack.id === 'editorial' ? 1.1 : 0;
  if (animated && wipe && time < wipe) {
    ctx.beginPath(); ctx.rect(title.x, title.y, title.w * ease(time / wipe), title.h + 3); ctx.clip();
  }
  const offset = animated && (pack.id === 'motion' || lowerThird || pack.id === 'editorial')
    ? (1 - ease(time / (pack.id === 'editorial' ? 1 : 0.7))) * title.w * 0.065 : 0;
  const pad = lowerThird ? 14 : 0;
  drawFittedText(ctx, label, { ...title, x: title.x + offset + pad, w: title.w - offset - pad * 2, y: title.y + (animated ? (1 - ease(time / 0.45)) * 3 : 0) },
    { size, font: pack.id === 'documentary' ? 'Georgia, serif' : pack.board ? 'Arial, sans-serif' : fonts.title,
      italic: Boolean(pack.board), weight: fonts.bodyWeight, ink, kind: 'title', rows: 2 });
  ctx.restore();
  if (animated && (stroke.underlineWidth || pack.board === 'drawing')) {
    const width = w * 0.11 * ease(time / 0.6);
    const y = title.y + title.h - 1;
    line(ctx, title.x + 2, y, title.x + 2 + width, y, videoInk(pack.board === 'drawing' ? '#c01d31' : stroke.underline, palette.bg, 3), pack.board === 'drawing' ? Math.max(stroke.underlineWidth, 3) : stroke.underlineWidth);
  }
}

export function drawVideoFrame(ctx: Canvas, scene: Scene, request: ResolvedVideoRequest, time: number, width: number, height: number,
  shot = 0, cues: Cue[] = [], image?: Image, incoming: Scene['transition'] = 'match', prepared?: PreparedVideoScene, voice?: VideoVoiceTrack) {
  const unit = Math.min(width, height) / 600, w = width / unit, h = height / unit;
  const { graph, direction, pack, seed, glyphs } = prepared ?? prepareVideoScene(scene, request, shot);
  const { content: safeContent, fontFloor } = videoSafeLayout(w, h);
  const cinematic = pack.id === 'cinematic';
  const documentary = pack.id === 'documentary';
  const editorial = pack.id === 'editorial';
  const sourceTag = (documentary || editorial) && request.references && scene.references.length
    ? (editorial ? 'Sources  ' : 'Source  ') + [...new Set(scene.references)].map(number => '[' + number + ']').join('  ') : '';
  const content = cinematic ? { ...safeContent, y: h * 0.075, h: h * 0.595 } : sourceTag
    ? { ...safeContent, h: safeContent.h - fontFloor * 1.45 } : safeContent;
  const starts = direction.objects.map(object => revealTime(object, cues, scene.duration));
  const activeNode = discussedObject(direction.objects.map((object, index) => ({ ...object, at: starts[index] })), cues, time).index;
  ctx.resetTransform(); ctx.scale(unit, unit); ctx.globalAlpha = 1;
  backdrop(ctx, pack, direction, w, h, seed, pack.motionPreset === 'off' ? 0 : time, request.letterbox);
  if (pack.board !== 'story') transition(ctx, scene, request, pack, incoming, shot, time, w, h);
  drawTitle(ctx, graph.short_title, pack, w, h, time, request.animatedText !== false && pack.motionPreset !== 'off', cinematic);
  trackVideoElement(ctx, 'content', 'Main content region', content);
  drawVideoDiagram({ ctx, area: content, pack, graph, scene, direction, glyphs, starts, seed, time, activeNode, fontFloor,
    request: { ...request, motion: pack.motionPreset }, poseTime: videoPoseTime(time, request.animateOnTwos, request.fps),
    progress: clamp(time / scene.duration), image, voice, flatIsometric: prepared?.flatIsometric });
  if (sourceTag) {
    const { palette, fonts } = pack.tokens;
    const strip = { x: content.x, y: content.y + content.h + fontFloor * 0.18, w: content.w, h: fontFloor * 1.18 };
    box(ctx, strip, palette.surface, editorial ? 2 : 6);
    drawFittedText(ctx, sourceTag, { ...strip, x: strip.x + 8, w: strip.w - 16 },
      { size: fontFloor, font: fonts.body, weight: fonts.bodyWeight, ink: videoInk(palette.ink, palette.surface), kind: 'label' });
  }
  if (pack.board === 'story') transition(ctx, scene, request, pack, incoming, shot, time, w, h);
  const active = request.narrationEnabled !== false && request.subtitles && cues.find(cue => time >= cue.start && time < cue.end);
  if (active) drawStudioCaption(ctx, active, time, w, h, pack, request.subtitleStyle === 'high-contrast');
}

const sourcePageSize = 8;
const sourcePageSeconds = 3;
export type VideoCitation = { number: number; name?: string };
export const videoCitationDuration = (citations: VideoCitation[]) => Math.ceil(citations.length / sourcePageSize) * sourcePageSeconds;

export function drawVideoCitations(ctx: Canvas, citations: VideoCitation[], style: ResolvedVideoRequest['style'], time: number, width: number, height: number,
  name?: string, accentColor?: string) {
  const unit = Math.min(width, height) / 600, w = width / unit, h = height / unit;
  const pack = stylePack(style, { theme: name, accentColor });
  const { fonts, palette } = pack.tokens;
  ctx.resetTransform(); ctx.scale(unit, unit); ctx.globalAlpha = 1;
  ctx.fillStyle = palette.bg; ctx.fillRect(0, 0, w, h);
  drawTitle(ctx, 'Sources', pack, w, h, time, false);
  const { content, fontFloor } = videoSafeLayout(w, h);
  box(ctx, content, palette.surface, 10);
  const start = Math.floor(time / sourcePageSeconds) * sourcePageSize;
  const rowHeight = content.h / sourcePageSize;
  citations.slice(start, start + sourcePageSize).forEach(({ number, name }, index) => {
    drawFittedText(ctx, `[${number}]${name ? ' ' + name : ''}`,
      { x: content.x + 20, y: content.y + index * rowHeight, w: content.w - 40, h: rowHeight },
      { kind: 'label', size: Math.max(20, fontFloor), font: fonts.body, weight: fonts.bodyWeight, ink: videoInk(palette.ink, palette.surface) });
  });
}

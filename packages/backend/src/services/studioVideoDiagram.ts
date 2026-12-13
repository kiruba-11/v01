import type { VideoVoiceTrack } from './studioKokoro.js';
import { drawInfographic } from './studioInfographic.js';
import type { Image } from '@napi-rs/canvas';
import { activeCharacterBeat, characterIdentity, defaultCharacterDirection, drawCharacter } from './studioCharacters.js';
import type { StylePack } from './studioStyleRegistry.js';
import { drawStudioGlyph, type StudioGlyph } from './studioVideoIcons.js';
import { solveDiagram } from './studioVideoLayout.js';
import { isAuditingVideoFrame, trackVideoElement } from './studioVideoLint.js';
import type { Scene, ResolvedVideoRequest, VideoDirection } from './studioMediaTypes.js';
import type { VideoScene } from './studioVideoScene.js';
import { blendVideoColor, drawFittedText, videoColorContrast, videoInk } from './studioVideoTypography.js';
import { box, clamp, cover, disk, ease, line, type Box, type Canvas } from './studioVisualAssets.js';

type DiagramOptions = {
  ctx: Canvas; area: Box; pack: StylePack; graph: VideoScene; scene: Scene; direction: VideoDirection;
  request: ResolvedVideoRequest; glyphs: StudioGlyph[]; starts: number[]; poseTime: number;
  seed: number; activeNode: number; time: number; progress: number; fontFloor: number; image?: Image; voice?: VideoVoiceTrack; flatIsometric?: boolean;
};

function partition(area: Box, supporting: boolean, featured = false) {
  if (!supporting) return { diagram: area };
  const wide = area.w >= 1.3 * area.h;
  const gap = Math.min(area.w, area.h) * 0.023;
  if (wide) {
    const w = area.w * (featured ? 0.26 : 0.154);
    return {
      diagram: { ...area, x: area.x + w + gap, w: area.w - w - gap },
      support: { ...area, w },
    };
  }
  const h = area.h * (featured ? 0.24 : 0.15);
  return {
    diagram: { ...area, h: area.h - h - gap },
    support: { ...area, y: area.y + area.h - h, h },
  };
}

function cardCorner(pack: StylePack) {
  return { paper: 14, film: 18, grid: 8, editorial: 3 }[pack.layoutTemplates.panel];
}

function supportingLayer(options: DiagramOptions, area: Box) {
  const { ctx, image, pack, direction, scene, poseTime, request } = options;
  const colors = pack.tokens.palette;
  box(ctx, area, colors.surface, cardCorner(pack));
  if (image) {
    ctx.save();
    ctx.globalAlpha = pack.capabilities.supports_characters ? 0.22 : 1;
    if (pack.id === 'documentary' || pack.id === 'cinematic') {
      ctx.beginPath(); ctx.rect(area.x, area.y, area.w, area.h); ctx.clip();
      const progress = request.motion === 'off' ? 0 : options.progress;
      const zoom = 1.05 + progress * (pack.id === 'documentary' ? 0.16 : 0.23);
      const dx = area.w * (zoom - 1), dy = area.h * (zoom - 1);
      cover(ctx, image, { x: area.x - dx * (0.2 + 0.6 * progress), y: area.y - dy * 0.45, w: area.w * zoom, h: area.h * zoom });
    } else cover(ctx, image, area);
    ctx.restore();
  }
  if (!pack.capabilities.supports_characters) return;
  const actors = (direction.characters?.length ? direction.characters : defaultCharacterDirection(scene)).slice(0, 2);
  const themeRig = pack.theme.character.rig;
  const rig = themeRig === 'scene' ? (pack.id === 'stickman' ? 'stickman' : 'character') : themeRig;
  const wide = area.w > area.h;
  for (const [index, actor] of actors.entries()) {
    const share = (index + 0.5) / actors.length;
    const height = wide ? area.h : area.h / actors.length;
    const width = wide ? area.w / actors.length : area.w;
    const scale = Math.min(width / (pack.id === 'character' ? 116 : 148), height / (pack.id === 'character' ? 158 : 185));
    const x = area.x + (wide ? share : 0.5) * area.w;
    const floor = wide ? area.y + area.h * 0.9 : area.y + share * area.h + height * 0.36;
    const { beat, at } = activeCharacterBeat(actor, poseTime, entry => entry.reveal * scene.duration);
    const active = options.activeNode;
    const act = active >= 0 && actor.role === 'guide' && beat.action !== 'hand-off' && beat.action !== 'celebrate'
      ? { ...beat, action: 'point' as const } : beat;
    const identity = characterIdentity(request.seed ?? 0, actor.role, request.characterStyle, pack.theme);
    const target = active >= 0 ? options.starts[active] : at;
    const bubble = beat.bubble && poseTime - at <= 4;
    const bubbleHeight = options.fontFloor * (height >= 150 ? 2.4 : 1.25);
    if (bubble) {
      const bounds = { x: x - width * 0.45, y: floor - height * 0.84, w: width * 0.9, h: bubbleHeight };
      const fill = blendVideoColor(colors.surface, colors.accent, 0.1);
      box(ctx, bounds, fill, 9);
      diagramLabel(options, beat.bubble!, { ...bounds, x: bounds.x + 3, w: bounds.w - 6 }, fill, height >= 150 ? 2 : 1);
    }
    const actorScale = bubble ? Math.min(scale, (height * 0.82 - bubbleHeight) / 155) : scale;
    const cue = options.voice?.timeline.find(cue => options.time >= cue.start && options.time < cue.end);
    const amplitude = options.voice?.rms?.[Math.floor(options.time * 24)] ?? 0;
    const mouth = cue && (cue.speaker ?? 0) === (actor.role === 'guide' ? 0 : 1) ? clamp(amplitude * 4.2) : 0;
    const previous = activeCharacterBeat(actor, Math.max(0, at - 0.001), entry => entry.reveal * scene.duration).beat.action;
    const face = wide && index > 0 ? -1 : 1;
    const animated = request.motion !== 'off';
    const approach = animated && rig === 'stickman' && active >= 0 ? ease((poseTime - target) / 0.48) * width * 0.07 : 0;
    drawCharacter(ctx, identity, rig, act, x + approach * face, floor, actorScale, face, poseTime,
      animated ? Math.max(0, poseTime - target) : 1, { previous, mouth, prop: rig === 'stickman' && active >= 0 });
  }
}

function diagramLabel(options: DiagramOptions, value: string, area: Box, fill: string, rows = 1) {
  const { ctx, pack, fontFloor } = options;
  const { fonts, palette } = pack.tokens;
  drawFittedText(ctx, value, area, {
    size: fontFloor, font: pack.board ? 'Arial, sans-serif' : fonts.body, italic: Boolean(pack.board), weight: fonts.bodyWeight, ink: videoInk(palette.ink, fill), kind: 'label', rows, align: 'center',
  });
}

function drawChart(options: DiagramOptions, area: Box) {
  const { ctx, pack, graph, fontFloor, progress } = options;
  const { palette } = pack.tokens;
  const fill = palette.surface;
  box(ctx, area, fill, cardCorner(pack));
  const bars = graph.chart!.bars;
  const insetX = area.w * 0.025;
  const top = area.y + fontFloor * 1.55;
  const bottom = area.y + area.h - fontFloor * 2.75;
  const plot = { x: area.x + insetX, w: area.w - insetX * 2, y: top, h: bottom - top };
  const low = Math.min(0, ...bars.map(bar => bar.value)), high = Math.max(0, ...bars.map(bar => bar.value));
  const divisor = Math.max(1, Math.abs(low), Math.abs(high));
  const span = high / divisor - low / divisor || 1;
  const zero = plot.y + plot.h * (high === 0 && low === 0 ? 1 : (high / divisor) / span);
  const stroke = videoInk(palette.accent, fill, 3);
  line(ctx, plot.x, zero, plot.x + plot.w, zero, stroke, 2);
  const cells = solveDiagram(plot, bars.length, 'chart');
  bars.forEach((bar, index) => {
    const cell = cells[index], middle = cell.x + cell.w / 2;
    const magnitude = Math.abs(bar.value / divisor) / span * plot.h * (options.request.motion === 'off' ? 1 : 0.35 + 0.65 * ease(progress));
    const y = bar.value >= 0 ? zero - magnitude : zero;
    box(ctx, { x: middle - cell.w * 0.28, y, w: cell.w * 0.56, h: Math.max(1, magnitude) }, stroke, 3);
    const inside = magnitude >= fontFloor * 1.6;
    const labelY = inside ? (bar.value >= 0 ? y + fontFloor * 0.12 : y + magnitude - fontFloor * 1.25)
      : bar.value >= 0 ? y - fontFloor * 1.28 : y + magnitude + fontFloor * 0.12;
    diagramLabel(options, String(bar.value), { x: middle - cell.w * 0.26,
      w: cell.w * 0.52, y: labelY, h: fontFloor * 1.15 }, inside ? stroke : fill);
    diagramLabel(options, bar.label, { ...cell, y: bottom + fontFloor * 0.8, h: fontFloor * 1.15 }, fill);
  });
}

function drawConnections(options: DiagramOptions, cells: Box[], color: string) {
  const { ctx, graph, pack, time } = options;
  const animated = options.request.motion !== 'off';
  const neon = pack.id === 'motion';
  const pulse = animated && pack.id === 'educational';
  const connector = (x: number, y: number, nx: number, ny: number) => {
    const extent = neon && animated ? ease(time / 1.1) : 1;
    ctx.save();
    if (neon) { ctx.shadowBlur = 11; ctx.shadowColor = color; }
    line(ctx, x, y, x + (nx - x) * extent, y + (ny - y) * extent, color, neon ? 5 : 3);
    if (pulse) {
      const p = (time / 1.5) % 1;
      disk(ctx, x + (nx - x) * p, y + (ny - y) * p, 3.5, color);
    }
    ctx.restore();
    return extent > 0.6;
  };
  const edgeById = new Map(graph.nodes.map((node, index) => [node.id, cells[index]]));
  for (const { from, to } of graph.edges) {
    const a = edgeById.get(from), b = edgeById.get(to);
    if (!a || !b) continue;
    if (Math.abs(a.y - b.y) < 1) {
      const right = a.x < b.x;
      const y = a.y + a.h * 0.5;
      const x1 = right ? a.x + a.w : a.x;
      const x2 = right ? b.x : b.x + b.w;
      if (!connector(x1, y, x2, y)) continue;
      const tip = (x1 + x2) / 2, end = right ? 1 : -1;
      line(ctx, tip - end * 2.8, y - 3.5, tip + end * 2.8, y, color, 2);
      line(ctx, tip - end * 2.8, y + 3.5, tip + end * 2.8, y, color, 2);
    } else {
      const x = (Math.max(a.x, b.x) + Math.min(a.x + a.w, b.x + b.w)) / 2;
      const y1 = a.y + a.h, y2 = b.y;
      if (!connector(x, y1, x, y2)) continue;
      const tip = (y1 + y2) / 2;
      line(ctx, x - 3.5, tip - 2.8, x, tip + 2.8, color, 2);
      line(ctx, x + 3.5, tip - 2.8, x, tip + 2.8, color, 2);
    }
  }
}


export function storyBoardIndex(time: number, duration: number, count: number) {
  return Math.min(count - 1, Math.floor(clamp(time / duration) * count));
}

function storyBoard(options: DiagramOptions, area: Box, card: string, accent: string) {
  const { ctx, graph, time, scene, fontFloor, request } = options;
  const count = graph.nodes.length;
  const animated = request.motion !== 'off';
  const index = storyBoardIndex(time, scene.duration, count);
  const { x, y, w, h } = area;
  const plate = blendVideoColor(card, accent, 0.08);
  box(ctx, area, card, 4);
  const pane = { x: x + w * 0.035, y: y + fontFloor * 2.35, w: w * 0.93, h: h - fontFloor * 3.25 };
  box(ctx, pane, plate, 3);
  const ink = videoInk(options.pack.tokens.palette.ink, plate);
  const stage = index === 0 ? 'Setup' : index === count - 1 ? 'Resolution' : 'Development';
  diagramLabel(options, stage + '  ·  ' + (index + 1) + ' / ' + count,
    { x, y: y + fontFloor * 0.3, w, h: fontFloor * 1.35 }, card);
  const size = Math.min(pane.w * 0.56, (pane.h - fontFloor * 2.5) * 0.76);
  const center = { x: x + w / 2, y: pane.y + (pane.h - fontFloor * 2.5) * 0.53 };
  const glyph = options.glyphs[index];
  const label = graph.nodes[index].label;
  trackVideoElement(ctx, 'icon', glyph.icon ? label : `Badge ${glyph.badge} — ${label}`,
    { x: center.x - size / 2, y: center.y - size / 2, w: size, h: size }, undefined, videoColorContrast(ink, plate));
  drawStudioGlyph(ctx, glyph, center.x, center.y, size, { ink, accent, plate, inverse: card }, options.pack.tokens.stroke, 'outline');
  diagramLabel(options, label, { x: pane.x + 6, y: pane.y + pane.h - fontFloor * 2.4, w: pane.w - 12, h: fontFloor * 2.2 }, plate, 2);
  const boardTime = time - index * scene.duration / count;
  if (animated && index > 0 && boardTime < 0.2) {
    const width = pane.w * (1 - ease(boardTime / 0.2));
    box(ctx, { ...pane, x: pane.x + pane.w - width, w: width }, card, 3);
  }
}

function drawMarker(ctx: Canvas, x: number, y: number, ink: string) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(-0.8);
  box(ctx, { x: 1, y: -4, w: 38, h: 8 }, '#c01d31', 3);
  box(ctx, { x: 8, y: -3, w: 5, h: 6 }, '#f7ecd6', 1);
  box(ctx, { x: -3, y: -1.7, w: 7, h: 3.4 }, ink, 1);
  ctx.restore();
}


function isoPlatform(ctx: Canvas, x: number, y: number, size: number, ink: string, fill: string) {
  const depth = size * 0.11;
  const half = size * 0.41, diagonal = size * 0.19;
  const face = (points: [number, number][], color: string) => {
    ctx.fillStyle = color; ctx.beginPath();
    points.forEach(([px, py], index) => index ? ctx.lineTo(px, py) : ctx.moveTo(px, py));
    ctx.closePath(); ctx.fill();
  };
  face([[x - half, y], [x, y + diagonal], [x, y + diagonal + depth], [x - half, y + depth]], blendVideoColor(fill, ink, 0.48));
  face([[x, y + diagonal], [x + half, y], [x + half, y + depth], [x, y + diagonal + depth]], blendVideoColor(fill, ink, 0.73));
  face([[x - half, y], [x, y - diagonal], [x + half, y], [x, y + diagonal]], blendVideoColor(fill, ink, 0.3));
}

function sceneQuote(scene: Scene) {
  const words = scene.turns[0].text.trim().split(/\s+/u);
  return words.slice(0, 7).join(' ') + (words.length > 7 ? '…' : '');
}

export function drawVideoDiagram(options: DiagramOptions) {
  const { ctx, pack, glyphs, graph, fontFloor, starts, time, activeNode } = options;
  const { palette, stroke } = pack.tokens;
  const { diagram, support } = partition(options.area, Boolean(options.image || pack.capabilities.supports_characters), pack.id === 'character');
  if (support) supportingLayer(options, support);
  if (graph.chart) {
    if (pack.id === 'infographic') drawInfographic(ctx, graph.chart, pack, diagram, fontFloor, time, options.request.motion !== 'off');
    else drawChart(options, diagram);
    return;
  }
  const educational = pack.id === 'educational';
  const steps = educational ? fontFloor * 1.7 : 0;
  if (educational) {
    const { x, y, w } = diagram;
    const count = graph.nodes.length;
    const current = Math.min(count, Math.max(1, activeNode + 1));
    drawFittedText(ctx, 'STEP ' + current + ' / ' + count, { x, y, w: w * 0.33, h: fontFloor * 1.18 },
      { size: fontFloor * 1.04, font: 'monospace', weight: 700, ink: videoInk(palette.ink, palette.bg), kind: 'label' });
    const rail = { x: x + w * 0.34, y: y + fontFloor * 0.53, w: w * 0.65, h: 4 };
    box(ctx, rail, blendVideoColor(palette.bg, palette.ink, 0.24), 2);
    box(ctx, { ...rail, w: rail.w * current / Math.max(1, count) }, videoInk(palette.accent, palette.bg, 3), 2);
  }
  const editorial = pack.id === 'editorial';
  const flagship = pack.id === 'reference';
  const isometric = pack.id === '3d' && !options.flatIsometric;
  const quoteHeight = editorial ? fontFloor * 1.9 : 0;
  const cells = solveDiagram({ ...diagram, y: diagram.y + steps, h: diagram.h - steps - quoteHeight }, graph.nodes.length, graph.relationship);
  if (editorial && cells.length === 3 && cells[0].y === cells[2].y) {
    const shift = cells[0].w * 0.15;
    cells[0].w += shift;
    cells[1].x += shift; cells[1].w -= shift * 0.5;
    cells[2].x += shift * 0.5; cells[2].w -= shift * 0.5;
  }
  if (editorial) {
    const quote = sceneQuote(options.scene);
    const strip = { x: diagram.x, y: diagram.y + diagram.h - quoteHeight + 5, w: diagram.w, h: quoteHeight - 5 };
    box(ctx, strip, palette.surface, 2);
    line(ctx, strip.x, strip.y + 1, strip.x + strip.w, strip.y + 1, videoInk(palette.ink, palette.surface, 3), 1);
    const gutter = strip.w * 0.23;
    diagramLabel(options, 'Fig. 1', { ...strip, w: gutter }, palette.surface);
    diagramLabel(options, '“' + quote + '”', { ...strip, x: strip.x + gutter, w: strip.w - gutter - 8 }, palette.surface);
  }
  if (!cells.length) return;
  const size = Math.min(...cells.map(cell => Math.min(cell.w * (flagship ? 0.74 : 0.62), (cell.h - fontFloor * 2.35) * (flagship ? 0.87 : 0.78))));
  const card = blendVideoColor(palette.surface, palette.ink, 0.025);
  if (pack.board === 'story') {
    storyBoard(options, diagram, card, videoInk(palette.accent, card));
    return;
  }
  const drawingBoard = pack.board === 'drawing';
  if (drawingBoard) box(ctx, diagram, card, 9);
  const ink = videoInk(palette.ink, card);
  const accent = videoInk(palette.accent, card);
  const plate = blendVideoColor(card, accent, 0.13);
  const glyphInk = videoInk(ink, plate);
  const inverse = videoInk(card, glyphInk);
  if (graph.relationship === 'flow') drawConnections(options, cells, videoInk(palette.accent, palette.bg, 3));
  for (const [index, cell] of cells.entries()) {
    const node = graph.nodes[index], glyph = glyphs[index];
    const cy = cell.y + (cell.h - fontFloor * 2.35) / 2 + fontFloor * 0.12;
    const cx = cell.x + cell.w / 2;
    const emphasis = activeNode === index ? 0.48 : 0.22;
    const border = blendVideoColor(card, accent, emphasis);
    const popCard = flagship && options.request.motion !== 'off' ? ease((time - index * 0.15) / 0.46) : 1;
    ctx.save();
    ctx.translate(0, (1 - popCard) * Math.min(4, fontFloor * 0.19));
    const radius = flagship ? 13 : cardCorner(pack);
    if (!drawingBoard) {
      box(ctx, cell, border, radius);
      box(ctx, { x: cell.x + 2, y: cell.y + 2, w: cell.w - 4, h: cell.h - 4 }, card, radius - 2);
    }
    if (!editorial && (pack.layoutTemplates.panel === 'editorial' || pack.layoutTemplates.panel === 'film')) {
      const marker = Math.min(12, size * 0.15);
      trackVideoElement(ctx, 'decoration', 'Illustration detail', { x: cell.x + 8, y: cell.y + 8, w: marker, h: marker });
      if (pack.layoutTemplates.panel === 'film') disk(ctx, cell.x + 8 + marker / 2, cell.y + 8 + marker / 2, marker / 2, border);
      else box(ctx, { x: cell.x + 8, y: cell.y + 8, w: marker, h: marker / 3 }, accent, 1);
    }
    if (editorial) {
      const numeral = { x: cell.x + 8, y: cell.y + 5, w: Math.min(cell.w * 0.32, fontFloor * 2.65), h: fontFloor * 1.55 };
      box(ctx, numeral, card, 1);
      drawFittedText(ctx, String(index + 1).padStart(2, '0'), numeral,
        { size: fontFloor * 1.43, font: 'Georgia, serif', weight: 700, ink, kind: 'label' });
    }
    if (educational) {
      const step = { x: cell.x + 6, y: cell.y + 6, w: fontFloor * 1.55, h: fontFloor * 1.35 };
      box(ctx, step, plate, 5);
      diagramLabel(options, String(index + 1).padStart(2, '0'), step, plate);
    }
    if (pack.id === 'motion') {
      ctx.save();
      ctx.globalAlpha = 0.48;
      for (let p = 0; p < 7; p++) {
        const hash = Math.imul(options.seed ^ (index * 47 + p * 19 + 1), 0x45d9f3b) >>> 0;
        const px = cell.x + cell.w * (0.12 + 0.76 * (hash % 997) / 997);
        const py = cell.y + cell.h * (0.09 + 0.56 * ((hash >>> 10) % 991) / 991) + Math.sin((options.request.motion === 'off' ? 0 : time) + p) * 3;
        const d = Math.min(4, size * 0.08);
        trackVideoElement(ctx, 'decoration', 'Particle', { x: px - d / 2, y: py - d / 2, w: d, h: d });
        disk(ctx, px, py, d / 2, accent);
      }
      ctx.restore();
    }
    const t = options.request.motion === 'off' ? 1 : ease((time - starts[index] + 0.12) / 0.35);
    const drift = options.request.motion === 'off' || options.direction.camera === 'hold' ? 0
      : Math.sin(options.progress * Math.PI) * Math.min(3, fontFloor * 0.1);
    const y = cy + (1 - t) * Math.min(5, fontFloor * 0.14) - drift;
    const mode = options.flatIsometric && pack.id === '3d' ? 'outline' : pack.iconRenderMode;
    const dolly = isometric && options.request.motion !== 'off'
      ? Math.sin(options.progress * Math.PI * 1.6 - index * 0.65) * Math.min(size * 0.05, 8) : 0;
    const objectX = cx + dolly;
    const foreground = mode === 'outline' && glyph.icon ? ink : glyphInk;
    const metrics = isAuditingVideoFrame(ctx) ? (mode === 'filled' ? videoColorContrast(inverse, glyphInk)
      : mode === 'flat-color' && glyph.icon ? videoColorContrast(accent, card)
        : mode === 'outline' && glyph.icon ? videoColorContrast(foreground, card) : videoColorContrast(foreground, plate)) : undefined;
    const pop = educational && options.request.motion !== 'off' ? ease((time - 0.13 * index) / 0.56) : 1;
    const zoom = options.request.motion === 'off' ? 1 : pack.id === 'cinematic' ? 0.91 + 0.15 * ease(options.progress)
      : pack.id === 'documentary' ? 0.96 + 0.07 * options.progress : 1;
    const glyphSize = size * zoom * (0.88 + 0.12 * pop + Math.sin(pop * Math.PI) * 0.11) * (0.92 + 0.08 * popCard);
    trackVideoElement(ctx, 'icon', glyph.icon ? node.label : `Badge ${glyph.badge} — ${node.label}`,
      { x: objectX - glyphSize / 2, y: y - glyphSize / 2, w: glyphSize, h: glyphSize }, undefined, metrics);
    const drawing = pack.board === 'drawing' && options.request.motion !== 'off';
    const pen = drawing ? ease((time - index * 0.36) / 0.85) : 1;
    ctx.save();
    if (pack.id === 'motion') { ctx.shadowColor = accent; ctx.shadowBlur = 12; }
    if (isometric) isoPlatform(ctx, objectX, y + glyphSize * 0.19, glyphSize, accent, card);
    drawStudioGlyph(ctx, glyph, objectX, y, glyphSize, { ink: foreground, accent, plate, inverse }, stroke, mode, Math.max(0.07, pen));
    ctx.restore();
    if (drawing && pen > 0 && pen < 1 && index === Math.min(cells.length - 1, Math.floor(time / 0.36))) {
      drawMarker(ctx, Math.min(cell.x + cell.w - 33, cx - size * 0.33 + size * 0.66 * pen), y - size * 0.09, ink);
    }
    ctx.save();
    if (drawing && pen < 1) {
      ctx.beginPath(); ctx.rect(cell.x, cell.y, cell.w * pen, cell.h); ctx.clip();
    }
    const label = { x: cell.x + 8, y: cell.y + cell.h - fontFloor * 2.35, w: cell.w - 16, h: fontFloor * 2.15 };
    const labelFill = pack.id === 'illustrated' || isometric ? plate : card;
    if (pack.id === 'illustrated' || isometric) box(ctx, label, labelFill, label.h * 0.44);
    diagramLabel(flagship ? { ...options, fontFloor: fontFloor * 1.12 } : options, node.label,
      pack.id === 'illustrated' ? { ...label, x: label.x + 4, w: label.w - 8 } : label, labelFill, 2);
    ctx.restore();
    ctx.restore();
  }
}

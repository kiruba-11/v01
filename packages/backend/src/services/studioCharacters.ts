import { isAuditingVideoFrame, trackVideoElement } from './studioVideoLint.js';
import type { CharacterDirection, ResolvedVideoRequest, Scene } from './studioMediaTypes.js';
import { loadVideoTheme, type VideoTheme } from './studioVideoThemes.js';
import { box, clamp, disk, ease, line, type Canvas } from './studioVisualAssets.js';

type Beat = CharacterDirection['beats'][number];
type Point = [number, number];
type Pose = { head: Point; hip: Point; shoulder: Point; hands: [Point, Point]; elbows: [Point, Point]; toes: [Point, Point] };
type Identity = { ink: string; limbs: string; outfit: string; skin: string; hair: string; accessory: string;
  head: string; shadow: string; weight: number; role: CharacterDirection['role'] };

export function characterIdentity(seed: number, role: CharacterDirection['role'], style: ResolvedVideoRequest['characterStyle'],
  theme: VideoTheme = loadVideoTheme('notebook')): Identity {
  const design = theme.character;
  const variant = design.variant === 'scene' ? style : design.variant;
  const base = (seed >>> 0) % design.wardrobe.length;
  const palette = design.wardrobe[(base + (role === 'guide' ? 0 : 1)) % design.wardrobe.length];
  const ink = variant === 'ink' ? design.inkVariant : design.ink;
  const colors = variant === 'ink' ? { outfit: design.inkOutfit, skin: design.inkSkin, hair: ink, accessory: design.inkAccessory } : palette;
  return { ...colors, ink, limbs: variant === 'color' ? colors.outfit : ink, role, head: design.head,
    shadow: design.shadow, weight: theme.stroke.width };
}

export function defaultCharacterDirection(scene: Pick<Scene, 'animation' | 'direction' | 'title'>): CharacterDirection[] {
  const object = scene.direction?.objects[0];
  const gesture = scene.animation === 'chart' ? 'explain' : scene.animation === 'map' ? 'walk' : 'point';
  return [
    { role: 'guide', position: 'left', beats: [
      { action: 'explain', expression: 'focused', reveal: 0 },
      { action: gesture, expression: 'happy', reveal: 0.36, mention: object?.mention ?? object?.label },
    ] },
    { role: 'learner', position: 'right', beats: [
      { action: 'listen', expression: 'curious', reveal: 0 },
      { action: 'think', expression: 'focused', reveal: 0.58 },
    ] },
  ];
}

export function activeCharacterBeat(actor: CharacterDirection, time: number, revealAt: (beat: Beat) => number) {
  const timeline = actor.beats.map(beat => ({ beat, at: revealAt(beat) })).sort((a, b) => a.at - b.at);
  return timeline.filter(entry => entry.at <= time).at(-1) ?? {
    beat: { action: 'listen', expression: 'curious', reveal: 0 } satisfies Beat, at: 0,
  };
}

export function characterPose(action: Beat['action'], time: number, phase: number): Pose {
  const swing = Math.sin(time * 7.4);
  const enter = ease(phase / 0.42);
  const stride = action === 'walk' ? 21 * swing : 0;
  const bounce = action === 'walk' ? -Math.abs(swing) * 6 : Math.sin(time * 3) * 2.1;
  const lean = (action === 'point' || action === 'hand-off') ? 9 * enter : action === 'think' ? -6 * enter : 0;
  const hip: Point = [lean * 0.22, -46 + bounce], shoulder: Point = [lean * 0.6, -89 + bounce];
  const head: Point = [lean, -115 + bounce];
  const toes: [Point, Point] = [[-15 + stride, -Math.max(0, swing) * (stride ? 7 : 0)], [17 - stride, Math.min(0, swing) * (stride ? 7 : 0)]];
  const left: Point = [-24, -52 + stride * 0.48 + bounce];
  let right: Point = [25, -53 - stride * 0.48 + bounce];
  switch (action) {
    case 'point': right = [55, -101 + Math.sin(time * 4) * 3]; break;
    case 'explain': right = [45, -69 - Math.sin(time * 5) * 14]; left[1] = -65 + Math.sin(time * 4) * 8; break;
    case 'hand-off': right = [53, -66 + Math.sin(time * 4) * 4]; left[1] = -70; break;
    case 'think': right = [15, -105]; left[0] = -14; break;
    case 'celebrate': right = [33, -131 + Math.sin(time * 7) * 6]; left[1] = -127 - Math.sin(time * 7) * 6; break;
    case 'listen': case 'walk': break;
  }
  const rightHand: Point = [25 + (right[0] - 25) * enter, -53 + (right[1] + 53) * enter];
  const elbows: [Point, Point] = [[(left[0] - 12) * 0.6, (shoulder[1] + left[1]) / 2 + 6],
    [(rightHand[0] + 16) * 0.62, (shoulder[1] + rightHand[1]) / 2 + 8]];
  return { head, hip, shoulder, hands: [left, rightHand], elbows, toes };
}

function limb(ctx: Canvas, start: Point, middle: Point, end: Point, color: string, width: number) {
  line(ctx, ...start, ...middle, color, width);
  line(ctx, ...middle, ...end, color, width);
}

export function drawCharacter(ctx: Canvas, identity: Identity, rig: 'stickman' | 'character',
  beat: Beat, x: number, floor: number, scale: number, face: number, time: number, phase: number,
  performance: { previous?: Beat['action']; mouth?: number; prop?: boolean } = {}) {
  const target = characterPose(beat.action, time, phase);
  const previous = performance.previous ? characterPose(performance.previous, time, 1) : target;
  const amount = ease(phase / 0.25);
  const mix = (a: Point, b: Point): Point => [a[0] + (b[0] - a[0]) * amount, a[1] + (b[1] - a[1]) * amount];
  const pose: Pose = {
    head: mix(previous.head, target.head), hip: mix(previous.hip, target.hip), shoulder: mix(previous.shoulder, target.shoulder),
    elbows: [mix(previous.elbows[0], target.elbows[0]), mix(previous.elbows[1], target.elbows[1])],
    hands: [mix(previous.hands[0], target.hands[0]), mix(previous.hands[1], target.hands[1])],
    toes: [mix(previous.toes[0], target.toes[0]), mix(previous.toes[1], target.toes[1])],
  };
  const { head, hip, shoulder, elbows, hands, toes } = pose;
  const filled = rig === 'character';
  const weight = identity.weight;
  ctx.save(); ctx.translate(x, floor); ctx.scale(scale, scale);
  ctx.globalAlpha = 0.16; ctx.fillStyle = identity.shadow; ctx.beginPath(); ctx.ellipse(0, 1, 28, 6, 0, 0, Math.PI * 2); ctx.fill();
  ctx.globalAlpha = 1; ctx.scale(face, 1);
  if (isAuditingVideoFrame(ctx)) {
    const margin = filled ? 26 : 24;
    const left = Math.min(head[0] - margin, ...hands.map(hand => hand[0] - 5), ...toes.map(toe => toe[0] - 2));
    const right = Math.max(head[0] + margin, ...hands.map(hand => hand[0] + 5), ...toes.map(toe => toe[0] + 10));
    const top = Math.min(head[1] - margin, ...hands.map(hand => hand[1] - 5));
    const bottom = Math.max(...toes.map(toe => toe[1])) + 5;
    trackVideoElement(ctx, 'character', identity.role, { x: left, y: top, w: right - left, h: bottom - top });
  }
  toes.forEach((toe, index) => {
    const knee: Point = [(hip[0] + toe[0]) / 2 + (index ? 7 : -7), (hip[1] + toe[1]) / 2];
    limb(ctx, hip, knee, toe, filled ? identity.ink : identity.limbs, (filled ? 10 : 3.5) * weight);
    line(ctx, toe[0] - 2, toe[1], toe[0] + 10, toe[1], identity.ink, (filled ? 7 : 3) * weight);
  });
  if (filled) {
    box(ctx, { x: shoulder[0] - 19, y: shoulder[1] - 3, w: 38, h: Math.max(39, hip[1] - shoulder[1] + 5) }, identity.outfit, 11);
    box(ctx, { x: shoulder[0] - 5, y: shoulder[1] + 7, w: 10, h: 12 }, identity.accessory, 3);
  } else {
    line(ctx, ...shoulder, ...hip, identity.limbs, 4.4 * weight);
    if (identity.role === 'guide') line(ctx, shoulder[0] - 10, shoulder[1] + 3, shoulder[0] + 10, shoulder[1] + 10, identity.accessory, 5 * weight);
  }
  hands.forEach((hand, index) => {
    const anchor: Point = [shoulder[0] + (filled ? (index === 0 ? -14 : 14) : 0), shoulder[1] + 4];
    limb(ctx, anchor, elbows[index], hand, filled ? identity.outfit : identity.limbs, (filled ? 8 : 3.5) * weight);
    disk(ctx, ...hand, filled ? 5 : 3.2, filled ? identity.skin : identity.ink);
  });
  if (performance.prop && beat.action === 'point') {
    const [x, y] = hands[1];
    line(ctx, x, y, x + 14, y - 12, identity.accessory, 3.2);
  }
  const radius = filled ? 23 : 21;
  disk(ctx, ...head, radius + 2.5, identity.ink);
  disk(ctx, ...head, radius, filled ? identity.skin : identity.head);
  if (filled) {
    ctx.fillStyle = identity.hair;
    ctx.beginPath(); ctx.arc(head[0] - 2, head[1] - 5, radius - 1, Math.PI, Math.PI * 2); ctx.fill();
    if (identity.role === 'learner') disk(ctx, head[0] - 14, head[1] - 22, 11, identity.hair);
  }
  const blink = ((time + (identity.role === 'guide' ? 0.4 : 1.9)) % 3.5) < 0.13;
  const eyeY = head[1] + (filled ? 0 : -4);
  for (const eye of [-6, 8]) {
    if (blink) line(ctx, head[0] + eye - 2, eyeY, head[0] + eye + 2, eyeY, identity.ink, 1.8 * weight);
    else disk(ctx, head[0] + eye, eyeY, beat.expression === 'surprised' ? 3.3 : 2.25, identity.ink);
  }
  ctx.strokeStyle = identity.ink; ctx.lineWidth = 2 * weight; ctx.lineCap = 'round';
  ctx.beginPath();
  const mouthX = head[0] + 2, mouthY = head[1] + 8;
  if (filled && (performance.mouth ?? 0) > 0.075) {
    ctx.ellipse(mouthX, mouthY + 2, 5, 1 + 7 * performance.mouth!, 0, 0, Math.PI * 2);
    ctx.fillStyle = identity.ink; ctx.fill();
  } else if (beat.expression === 'surprised' && !filled) {
    ctx.ellipse(mouthX, mouthY + 2, 3.8, 5, 0, 0, Math.PI * 2);
  } else {
    ctx.moveTo(mouthX - 6, mouthY);
    ctx.quadraticCurveTo(mouthX, mouthY + (beat.expression === 'happy' ? 11 : 3) , mouthX + 6, mouthY);
  }
  ctx.stroke();
  if (beat.expression === 'curious') line(ctx, head[0] - 10, eyeY - 7, head[0] - 3, eyeY - 9, identity.ink, 1.8 * weight);
  ctx.restore();
}

export function actorProgress(time: number, start: number) {
  return clamp((time - start) / 2);
}

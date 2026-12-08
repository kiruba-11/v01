import type { CharacterDirection, ResolvedVideoRequest, Scene } from './studioMediaTypes.js';
import { box, clamp, disk, ease, line, type Canvas } from './studioVisualAssets.js';

type Beat = CharacterDirection['beats'][number];
type Point = [number, number];
type Pose = { head: Point; hip: Point; shoulder: Point; hands: [Point, Point]; elbows: [Point, Point]; toes: [Point, Point] };
type Identity = { ink: string; limbs: string; outfit: string; skin: string; hair: string; accessory: string; role: CharacterDirection['role'] };

const wardrobes = [
  { outfit: '#d76641', skin: '#f1bd8e', hair: '#412824', accessory: '#f5ce58' },
  { outfit: '#427d83', skin: '#ad735c', hair: '#231d32', accessory: '#f19d74' },
  { outfit: '#665abb', skin: '#e8a882', hair: '#392925', accessory: '#e3d764' },
  { outfit: '#a33c68', skin: '#8e5e48', hair: '#211b25', accessory: '#a2d4da' },
];

export function characterIdentity(seed: number, role: CharacterDirection['role'], style: ResolvedVideoRequest['characterStyle']): Identity {
  const base = (seed >>> 0) % wardrobes.length;
  const palette = wardrobes[(base + (role === 'guide' ? 0 : 1)) % wardrobes.length];
  const ink = style === 'ink' ? '#222c38' : '#29222b';
  const colors = style === 'ink' ? { outfit: '#9da7ac', skin: '#fbf5e9', hair: ink, accessory: '#555f6b' } : palette;
  return { ...colors, ink, limbs: style === 'color' ? colors.outfit : ink, role };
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
  beat: Beat, x: number, floor: number, scale: number, face: number, time: number, phase: number) {
  const pose = characterPose(beat.action, time, phase);
  const { head, hip, shoulder, elbows, hands, toes } = pose;
  const filled = rig === 'character';
  const shadow = '#192632';
  ctx.save(); ctx.translate(x, floor); ctx.scale(scale, scale);
  ctx.globalAlpha = 0.16; ctx.fillStyle = shadow; ctx.beginPath(); ctx.ellipse(0, 1, 28, 6, 0, 0, Math.PI * 2); ctx.fill();
  ctx.globalAlpha = 1; ctx.scale(face, 1);
  toes.forEach((toe, index) => {
    const knee: Point = [(hip[0] + toe[0]) / 2 + (index ? 7 : -7), (hip[1] + toe[1]) / 2];
    limb(ctx, hip, knee, toe, filled ? identity.ink : identity.limbs, filled ? 10 : 3.5);
    line(ctx, toe[0] - 2, toe[1], toe[0] + 10, toe[1], identity.ink, filled ? 7 : 3);
  });
  if (filled) {
    box(ctx, { x: shoulder[0] - 19, y: shoulder[1] - 3, w: 38, h: Math.max(39, hip[1] - shoulder[1] + 5) }, identity.outfit, 11);
    box(ctx, { x: shoulder[0] - 5, y: shoulder[1] + 7, w: 10, h: 12 }, identity.accessory, 3);
  } else {
    line(ctx, ...shoulder, ...hip, identity.limbs, 4.4);
    if (identity.role === 'guide') line(ctx, shoulder[0] - 10, shoulder[1] + 3, shoulder[0] + 10, shoulder[1] + 10, identity.accessory, 5);
  }
  hands.forEach((hand, index) => {
    const anchor: Point = [shoulder[0] + (filled ? (index === 0 ? -14 : 14) : 0), shoulder[1] + 4];
    limb(ctx, anchor, elbows[index], hand, filled ? identity.outfit : identity.limbs, filled ? 8 : 3.5);
    disk(ctx, ...hand, filled ? 5 : 3.2, filled ? identity.skin : identity.ink);
  });
  const radius = filled ? 23 : 21;
  disk(ctx, ...head, radius + 2.5, identity.ink);
  disk(ctx, ...head, radius, filled ? identity.skin : '#fcf7ea');
  if (filled) {
    ctx.fillStyle = identity.hair;
    ctx.beginPath(); ctx.arc(head[0] - 2, head[1] - 5, radius - 1, Math.PI, Math.PI * 2); ctx.fill();
    if (identity.role === 'learner') disk(ctx, head[0] - 14, head[1] - 22, 11, identity.hair);
  }
  const blink = ((time + (identity.role === 'guide' ? 0.4 : 1.9)) % 3.5) < 0.13;
  const eyeY = head[1] + (filled ? 0 : -4);
  for (const eye of [-6, 8]) {
    if (blink) line(ctx, head[0] + eye - 2, eyeY, head[0] + eye + 2, eyeY, identity.ink, 1.8);
    else disk(ctx, head[0] + eye, eyeY, beat.expression === 'surprised' ? 3.3 : 2.25, identity.ink);
  }
  ctx.strokeStyle = identity.ink; ctx.lineWidth = 2; ctx.lineCap = 'round';
  ctx.beginPath();
  const mouthX = head[0] + 2, mouthY = head[1] + 8;
  if (beat.expression === 'surprised') {
    ctx.ellipse(mouthX, mouthY + 2, 3.8, 5, 0, 0, Math.PI * 2);
  } else {
    ctx.moveTo(mouthX - 6, mouthY);
    ctx.quadraticCurveTo(mouthX, mouthY + (beat.expression === 'happy' ? 11 : 3) + Math.sin(time * 13) * (beat.action === 'explain' ? 2.8 : 0), mouthX + 6, mouthY);
  }
  ctx.stroke();
  if (beat.expression === 'curious') line(ctx, head[0] - 10, eyeY - 7, head[0] - 3, eyeY - 9, identity.ink, 1.8);
  ctx.restore();
}

export function actorProgress(time: number, start: number) {
  return clamp((time - start) / 2);
}

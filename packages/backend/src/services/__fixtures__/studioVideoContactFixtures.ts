import { createCanvas } from '@napi-rs/canvas';
import { mediaRequest, resolveVideoRequest, type Scene } from '../studioMediaTypes.js';
import { auditVideoFrame } from '../studioVideoLint.js';
import { drawVideoFrame, prepareVideoScene } from '../studioVideoStyles.js';
import { studioStyleIds, type StudioStyleId } from '../studioStyleRegistry.js';
import type { Cue } from '../studioAudio.js';

export const fixtureGeometry = { width: 384, height: 216, header: 30, columns: 4 };
export const flowFixture = {
  title: 'How watering works',
  short_title: 'How watering works',
  visual: 'The soil sensor activates a valve and water flows through a supply line.',
  labels: ['Soil sensor', 'Water valve', 'Supply line'],
  animation: 'flow', transition: 'match', duration: 6, values: [], references: [1],
  turns: [{ speaker: 0, text: 'The soil sensor opens the water valve. Water flows through the supply line.' }],
  direction: {
    composition: 'sequence', environment: 'paper', camera: 'track', headline: 'top', palette: 'earth',
    subject: 'Watering from sensor to supply line',
    objects: [
      { label: 'Soil sensor', icon_description: 'soil sensor', kind: 'tool', reveal: 0, mention: 'soil sensor' },
      { label: 'Water valve', icon_description: 'water valve', kind: 'water', reveal: 0.18, mention: 'water valve' },
      { label: 'Supply line', icon_description: 'supply line', kind: 'network', reveal: 0.35, mention: 'supply line' },
    ],
  },
} satisfies Scene;
export const chartFixture = {
  ...flowFixture, title: 'Watering cycles by bed', short_title: 'Watering cycles by bed',
  visual: 'Compare where automatic watering ran most often.', labels: ['Herbs', 'Tomatoes', 'Greens'],
  animation: 'chart', values: [2, 5, 3],
  turns: [{ speaker: 0, text: 'Tomatoes received five watering cycles.' }],
  direction: { ...flowFixture.direction, objects: [
    { label: 'Herbs', icon_description: 'sprout', kind: 'data', reveal: 0 },
    { label: 'Tomatoes', icon_description: 'sprout', kind: 'data', reveal: 0.18 },
    { label: 'Greens', icon_description: 'sprout', kind: 'data', reveal: 0.35 },
  ] },
} satisfies Scene;
export const fixtureNames = ['Watering flow', 'Watering cycles'];
export function fixtureCues(scene: Scene): Cue[] {
  return scene.animation === 'chart' ? [{ text: 'Tomatoes received five watering cycles.', start: 0, end: 5 }] : [
    { text: 'The soil sensor opens the water valve.', start: 0, end: 2.5 },
    { text: 'Water flows through the supply line.', start: 2.75, end: 5 },
  ];
}
export const fixtureTime = 3.25;


export const videoStyleFixtures = [flowFixture, chartFixture] as const;

export function fixtureCoordinate(styleIndex: number, fixtureIndex: number) {
  const { width, height, header, columns } = fixtureGeometry;
  const index = styleIndex * videoStyleFixtures.length + fixtureIndex;
  return { x: index % columns * width, y: Math.floor(index / columns) * (height + header) };
}

export function createContactSheet() {
  const { width, height, header, columns } = fixtureGeometry;
  return createCanvas(width * columns, (height + header) * Math.ceil(studioStyleIds.length * videoStyleFixtures.length / columns));
}

export function renderStyleFixture(style: StudioStyleId, scene: Scene, native = true, audit = false) {
  const { width, height } = fixtureGeometry;
  const frame = createCanvas(width, height);
  const parsed = mediaRequest.parse({ type: 'video-overview', style, aspect: '16:9', duration: 15, seed: 19 });
  if (parsed.type !== 'video-overview') throw new Error('Expected Video Overview request.');
  const settings = resolveVideoRequest(parsed);
  const prepared = prepareVideoScene(scene, settings, 0, native);
  const ctx = frame.getContext('2d');
  const time = style === 'whiteboard' && scene.animation !== 'chart' ? 0.68 : fixtureTime;
  const draw = () => drawVideoFrame(ctx, scene, settings, time, width, height, 0,
    fixtureCues(scene), undefined, 'match', prepared);
  const trace = audit ? auditVideoFrame(ctx, width, height, draw) : undefined;
  if (!audit) draw();
  return { frame, trace, prepared };
}

import { createCanvas, loadImage, type Canvas } from '@napi-rs/canvas';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { mediaRequest, resolveVideoRequest, sceneSchema, videoStyle } from './studioMediaTypes.js';
import { collectVideoCitations } from './studioVideo.js';
import { matchStudioIcon, resolveStudioGlyph } from './studioVideoIcons.js';
import { discussedObject, drawVideoCitations, drawVideoFrame, videoCitationDuration, videoPoseTime } from './studioVideoStyles.js';

import { solveDiagram, videoSafeLayout } from './studioVideoLayout.js';
import { auditVideoFrame, lintVideoFrame } from './studioVideoLint.js';
import { loadVideoTheme, listVideoThemes, parseVideoTheme } from './studioVideoThemes.js';

const scene = sceneSchema.parse({
  title: 'How intake fans cool a computer enclosure safely',
  short_title: 'How intake fans cool a computer enclosure',
  visual: 'A cooling fan and an electrical symbol',
  duration: 4,
  labels: ['Intake', 'Power'],
  turns: [{ speaker: 0, text: 'The fan draws in cool air.' }],
  references: [2, 1, 2],
  transition: 'match',
  direction: {
    composition: 'split', environment: 'paper', camera: 'hold', headline: 'bottom', palette: 'earth', subject: 'Cooling',
    objects: [
      { label: 'Intake component', icon_description: 'fan intake', kind: 'tool', reveal: 0 },
      { label: 'Power component', icon_description: 'lightning bolt', kind: 'idea', reveal: 0.25 },
    ],
  },
});
const settings = mediaRequest.parse({
  type: 'video-overview', aspect: '16:9', style: 'stickman', subtitles: true, duration: 15, seed: 12, motion: 'off',
});
if (settings.type !== 'video-overview') throw new Error('Expected video settings');
const request = resolveVideoRequest(settings);

async function expectGolden(name: string, canvas: Canvas) {
  const file = new URL(`./__snapshots__/${name}.png`, import.meta.url);
  if (process.env.UPDATE_STUDIO_GOLDEN === '1') await fs.writeFile(file, await canvas.encode('png'));
  const expected = await loadImage(await fs.readFile(file));
  const { width, height } = canvas;
  expect([expected.width, expected.height]).toEqual([width, height]);
  const baseline = createCanvas(width, height).getContext('2d');
  baseline.drawImage(expected, 0, 0);
  const a = baseline.getImageData(0, 0, width, height).data;
  const b = canvas.getContext('2d').getImageData(0, 0, width, height).data;
  let different = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 28) different++;
  }
  expect(different / (width * height)).toBeLessThan(0.02);
}

describe('Studio video visuals', () => {
  it('matches the described object and rejects uncertain matches', () => {
    expect(matchStudioIcon('fan intake')).toBe('fan');
    expect(matchStudioIcon('radiator')).toBe('heater');
    expect(matchStudioIcon('lightning bolt')).toBe('zap');
    expect(matchStudioIcon('light bulb')).toBe('lightbulb');
    expect(matchStudioIcon('purple megastructure rotating near the moon')).toBeUndefined();
    expect(matchStudioIcon('industrial cooling fan', 0.9)).toBeUndefined();
    expect(matchStudioIcon('industrial cooling fan', 0.6)).toBe('fan');
  });

  it('chooses irrigation glyphs and falls back without substituting unrelated symbols', () => {
    expect(resolveStudioGlyph('soil sensor', 0)).toEqual({ icon: 'gauge' });
    expect(resolveStudioGlyph('water valve', 1)).toEqual({ icon: 'faucet' });
    expect(resolveStudioGlyph('supply line', 2)).toEqual({ icon: 'route' });
    expect(matchStudioIcon('soil-sensor gear barcode', 0.4)).not.toBe('settings');
    expect(resolveStudioGlyph('unrecognizable purple megastructure', 2)).toEqual({ badge: '3' });
  });

  it('uses at least 75% of the layout area for 2–6 subjects in each relationship', () => {
    for (const [width, height] of [[1067, 600], [600, 1067], [600, 600]]) {
      const { content } = videoSafeLayout(width, height);
      for (const relation of ['flow', 'compare', 'list', 'chart'] as const) {
        for (let count = 2; count <= 6; count++) {
          const cells = solveDiagram(content, count, relation);
          expect(cells).toHaveLength(count);
          expect(cells.reduce((sum, cell) => sum + cell.w * cell.h, 0) / (content.w * content.h)).toBeGreaterThan(0.75);
        }
      }
    }
  });

  it('keeps six portrait fallback glyphs and two caption lines inside the safe area', () => {
    const ctx = createCanvas(360, 640).getContext('2d');
    const six = { ...scene, labels: Array.from({ length: 6 }, (_, i) => `Subject ${i + 1}`),
      direction: { ...scene.direction!, objects: Array.from({ length: 6 }, (_, i) => ({
        ...scene.direction!.objects[0], label: `Subject ${i + 1}`, icon_description: 'unknown structured subject', reveal: 0,
      })) },
    };
    const audit = auditVideoFrame(ctx, 360, 640, () => drawVideoFrame(ctx, six,
      { ...request, aspect: '9:16', theme: 'dark-tech' }, 1.5, 360, 640, 0,
      [{ text: 'The first group takes a reading.\nThe next group checks that reading.', start: 0, end: 3 }]));
    expect(audit.elements.filter(element => element.kind === 'icon')).toHaveLength(6);
    expect(audit.elements.filter(element => element.kind === 'icon').every(element => (element.contrast ?? 0) >= 4.5)).toBe(true);
    expect(lintVideoFrame(audit)).toEqual([]);
  });

  it('fits a six-bar chart with positive, zero, and negative values in a portrait frame', () => {
    const ctx = createCanvas(360, 640).getContext('2d');
    const chart = { ...scene, animation: 'chart' as const,
      labels: ['Planning', 'Supplies', 'Labor', 'Transport', 'Testing', 'Other'],
      values: [-2, 1, 0, -8, 12, -1],
    };
    const trace = auditVideoFrame(ctx, 360, 640, () => drawVideoFrame(ctx, chart, {
      ...request, aspect: '9:16', style: 'documentary', theme: 'dark-tech',
    }, 1.5, 360, 640));
    expect(trace.elements.filter(element => element.kind === 'label' && !element.name.startsWith('Source'))).toHaveLength(12);
    expect(trace.elements.some(element => element.name.startsWith('Source'))).toBe(true);
    expect(lintVideoFrame(trace)).toEqual([]);
  });

  it('shortens titles and deduplicates source credits', () => {
    expect(scene.short_title).toBe('How intake fans cool a computer');
    const citations = collectVideoCitations([scene, { ...scene, references: [2, 3] }],
      [{ name: 'Airflow guide' }, { name: 'Electrical diagrams' }]);
    expect(citations).toEqual([
      { number: 1, name: 'Airflow guide' }, { number: 2, name: 'Electrical diagrams' }, { number: 3, name: undefined },
    ]);
    expect(videoCitationDuration(citations)).toBe(3);
  });

  it('renders every style when the icon description has no match', () => {
    const ctx = createCanvas(640, 360).getContext('2d');
    const unknown = { ...scene, direction: { ...scene.direction!,
      objects: [{ ...scene.direction!.objects[0], icon_description: 'unrecognizable purple megastructure' }],
    } };
    for (const style of videoStyle.options) {
      const trace = auditVideoFrame(ctx, 640, 360, () => drawVideoFrame(ctx, unknown, { ...request, style }, 0, 640, 360));
      expect(trace.elements.filter(element => element.kind === 'icon').map(element => element.name)).toEqual(['Badge 1 — Intake component']);
      expect(lintVideoFrame(trace), style).toEqual([]);
    }
  });

  it('renders the stick-figure scene and its source card against golden frames', async () => {
    const canvas = createCanvas(1280, 720);
    const ctx = canvas.getContext('2d');
    const cues = [{
      text: 'The fan draws in cool air.', start: 0, end: 3,
      words: ['The', 'fan', 'draws', 'in', 'cool', 'air.'].map((text, index) => ({ text, start: index / 2, end: (index + 1) / 2 })),
    }];
    drawVideoFrame(ctx, scene, request, 1.5, 1280, 720, 0, cues);
    const assertedScene = await canvas.encode('png');
    await expectGolden('studio-stickman', canvas);
    drawVideoFrame(ctx, { ...scene, short_title: undefined, references: [], direction: { ...scene.direction!, headline: 'side' } },
      request, 1.5, 1280, 720, 0, cues);
    expect(await canvas.encode('png')).toEqual(assertedScene);
    drawVideoCitations(ctx, collectVideoCitations([scene], [{ name: 'Airflow guide' }, { name: 'Electrical diagrams' }]), request.style, 0, 1280, 720);
    await expectGolden('studio-sources', canvas);
  });
});

describe('Studio video themes and motion', () => {
  it.each(['notebook', 'whiteboard', 'blueprint', 'chalkboard', 'dark-tech'])('renders the %s theme against its golden frame', async theme => {
    const canvas = createCanvas(1280, 720);
    drawVideoFrame(canvas.getContext('2d'), scene, { ...request, theme, motion: 'subtle', animateOnTwos: true }, 1.5, 1280, 720, 0,
      [{ text: 'The fan draws in cool air.', start: 0, end: 3 }]);
    await expectGolden('theme-' + theme, canvas);
  });

  it('loads custom themes and identifies invalid theme fields and names', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'sourcepilot-themes-'));
    vi.stubEnv('STUDIO_VIDEO_THEME_DIR', directory);
    try {
      const theme = { ...loadVideoTheme('notebook'), label: 'Custom fixture' };
      await fs.writeFile(path.join(directory, 'custom-fixture.json'), JSON.stringify(theme));
      expect(listVideoThemes()).toContainEqual({ name: 'custom-fixture', label: 'Custom fixture' });
      expect(loadVideoTheme('custom-fixture')).toEqual(theme);
      expect(() => loadVideoTheme('../notebook')).toThrow('Invalid video theme name');
      expect(() => loadVideoTheme('missing-fixture')).toThrow('Unknown video theme');
      expect(() => parseVideoTheme('bad', '{')).toThrow('invalid JSON');
      expect(() => parseVideoTheme('bad', JSON.stringify({ ...theme, palette: { ...theme.palette, bg: 'blue' } })))
        .toThrow('palette.bg: Expected a six-digit hex color');
    } finally {
      vi.unstubAllEnvs();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it('targets the object mentioned in the active caption over a newer reveal', () => {
    const props = scene.direction!.objects.map((object, index) => ({ ...object, at: index }));
    expect(discussedObject(props, [{ text: 'The fan draws cool air.', start: 1.2, end: 2 }], 1.5))
      .toEqual({ index: 0, start: 1.2 });
    expect(discussedObject(props, [], 1.5)).toEqual({ index: 1, start: 1 });
  });

  it('holds each character pose for two frames at 24 fps and leaves continuous motion available', () => {
    const frames = [0, 1 / 24, 2 / 24, 3 / 24];
    expect(frames.map(time => videoPoseTime(time, true))).toEqual([0, 0, 1 / 12, 1 / 12]);
    expect(frames.map(time => videoPoseTime(time))).toEqual(frames);
    const canvas = createCanvas(320, 180);
    const ctx = canvas.getContext('2d');
    drawVideoFrame(ctx, scene, request, 0.24, 320, 180);
    const baseline = canvas.toBuffer('image/png');
    drawVideoFrame(ctx, scene, { ...request, motion: 'expressive' }, 0.24, 320, 180);
    expect(canvas.toBuffer('image/png').equals(baseline)).toBe(false);
  });
});


it('reflows a short portrait flow top to bottom rather than cropping the landscape layout', () => {
  const portrait = solveDiagram(videoSafeLayout(600, 1066.67).content, 3, 'flow');
  const landscape = solveDiagram(videoSafeLayout(1066.67, 600).content, 3, 'flow');
  expect(new Set(portrait.map(cell => cell.x)).size).toBe(1);
  expect(new Set(portrait.map(cell => cell.y)).size).toBe(3);
  expect(new Set(landscape.map(cell => cell.y)).size).toBe(1);
});

import { createCanvas, loadImage } from '@napi-rs/canvas';
import fs from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { fixtureCoordinate, fixtureGeometry, flowFixture, renderStyleFixture, videoStyleFixtures } from './__fixtures__/studioVideoContactFixtures.js';
import { selectCompatibleStyle, studioStyleIds, studioStyleRegistry } from './studioStyleRegistry.js';
import { auditVideoFrame, contrastRatio, lintVideoFrame, trackMissingVideoNode, trackVideoElement } from './studioVideoLint.js';
import { normalizeVideoScene, videoSceneSchema } from './studioVideoScene.js';
import { videoStyle } from './studioMediaTypes.js';

describe('Studio video style registry', () => {
  it('maps all 13 saved IDs and resolves required capabilities explicitly', () => {
    expect(videoStyle.options).toEqual(studioStyleIds);
    expect(studioStyleIds).toHaveLength(13);
    expect(Object.values(studioStyleRegistry).map(entry => entry.name)).toContain('Whiteboard Animation');
    expect(selectCompatibleStyle('motion', ['chart'])).toEqual({ id: 'motion', unsupported: [], unresolved: [] });
    expect(selectCompatibleStyle('documentary', ['chart']).id).toBe('documentary');
    expect(selectCompatibleStyle('reference', ['characters']).id).toBe('stickman');
    expect(selectCompatibleStyle('editorial', ['3d']).id).toBe('3d');
    expect(selectCompatibleStyle('cinematic', ['chart', 'characters']).id).toBe('stickman');
    expect(renderStyleFixture('documentary', videoStyleFixtures[1], false).prepared.pack.id).toBe('documentary');
  });

  it('normalizes legacy storyboards and validates graph and speaker references', () => {
    const scene = normalizeVideoScene(flowFixture, flowFixture.direction!);
    expect(scene.nodes.map(node => node.icon_query)).toEqual(['soil sensor', 'water valve', 'supply line']);
    expect(scene.edges).toEqual([{ from: 'node-1', to: 'node-2' }, { from: 'node-2', to: 'node-3' }]);
    expect(scene.narration).toEqual(flowFixture.turns);
    expect(videoSceneSchema.safeParse({ ...scene, edges: [{ from: 'node-1', to: 'missing' }] }).success).toBe(false);
    expect(videoSceneSchema.safeParse({ ...scene, nodes: [scene.nodes[0], scene.nodes[0]] }).success).toBe(false);
    expect(videoSceneSchema.safeParse({ ...scene, speakers: [{ id: 1 }] }).success).toBe(false);
  });

  it('matches the after golden and passes visual lint for all 26 native fixtures', async () => {
    const before = await fs.readFile(new URL('./__snapshots__/style-registry-before.png', import.meta.url));
    const after = await fs.readFile(new URL('./__snapshots__/style-registry-after.png', import.meta.url));
    expect(after.equals(before)).toBe(false);
    const golden = await loadImage(after);
    const { width, height, header } = fixtureGeometry;
    const expected = createCanvas(width, height).getContext('2d');
    for (const [styleIndex, style] of studioStyleIds.entries()) {
      for (const [fixtureIndex, scene] of videoStyleFixtures.entries()) {
        const { x, y } = fixtureCoordinate(styleIndex, fixtureIndex);
        expected.drawImage(golden, x, y + header, width, height, 0, 0, width, height);
        const { frame, trace } = renderStyleFixture(style, scene, true, true);
        expect(lintVideoFrame(trace!), `${style} fixture ${fixtureIndex + 1}`).toEqual([]);
        if (!fixtureIndex) expect(trace!.elements.filter(element => element.kind === 'icon')).toHaveLength(style === 'whiteboard-story' ? 1 : 3);
        const a = expected.getImageData(0, 0, width, height).data;
        const b = frame.getContext('2d').getImageData(0, 0, width, height).data;
        let changed = 0;
        for (let i = 0; i < a.length; i += 4) {
          if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 24) changed++;
        }
        expect(changed / (width * height), `${style} fixture ${fixtureIndex + 1}`).toBeLessThan(0.0025);
      }
    }
  });
});

it('reports each visual lint rule against the drawing trace and sampled paint', () => {
  const ctx = createCanvas(200, 100).getContext('2d');
  const audit = auditVideoFrame(ctx, 200, 100, () => {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 200, 100);
    trackVideoElement(ctx, 'title', 'Tiny title', { x: 15, y: 6, w: 30, h: 4 }, { size: 4, color: '#bbbbbb' });
    trackVideoElement(ctx, 'label', 'Tiny label', { x: 12, y: 40, w: 18, h: 2 }, { size: 2, color: '#dddddd' });
    trackVideoElement(ctx, 'content', 'Main content', { x: 12, y: 18, w: 160, h: 64 });
    trackVideoElement(ctx, 'caption', 'Caption', { x: 12, y: 75, w: 65, h: 14 });
    trackVideoElement(ctx, 'icon', 'Fan', { x: 7, y: 10, w: 8, h: 8 });
    trackVideoElement(ctx, 'decoration', 'Swirl', { x: 30, y: 40, w: 12, h: 12 });
    trackMissingVideoNode(ctx, 'Unknown object', 'invented device');
  });
  const issues = lintVideoFrame(audit);
  expect(new Set(issues.map(issue => issue.rule))).toEqual(new Set([
    'text-size', 'contrast', 'safe-margin', 'caption-overlap', 'decoration-size', 'missing-icon',
  ]));
  expect(issues.find(issue => issue.element === 'Tiny title' && issue.rule === 'contrast')?.message).toContain('requires 3:1');
  expect(issues.find(issue => issue.element === 'Tiny label' && issue.rule === 'contrast')?.message).toContain('requires 4.5:1');
  expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBe(21);
  expect(renderStyleFixture('infographic', videoStyleFixtures[1], true, true).trace?.elements.some(element => element.kind === 'label')).toBe(true);
  const missing = { ...flowFixture, direction: { ...flowFixture.direction!,
    objects: [{ ...flowFixture.direction!.objects[0], icon_description: 'unknown purple megastructure' }],
  } };
  const trace = renderStyleFixture('motion', missing, true, true).trace!;
  expect(lintVideoFrame(trace)).toEqual([]);
  expect(trace.elements.filter(element => element.kind === 'icon').map(element => element.name)).toEqual(['Badge 1 — Soil sensor']);

});

it.each(['bar', 'line', 'donut', 'progress'] as const)('renders a readable infographic %s with a key datum and a text alternative', kind => {
  const scene = { ...videoStyleFixtures[1], chartType: kind };
  const { trace, prepared } = renderStyleFixture('infographic', scene, true, true);
  expect(prepared.graph.chart).toMatchObject({ kind, alt: 'Herbs: 2; Tomatoes: 5; Greens: 3' });
  expect(trace!.elements.some(element => element.name.startsWith('Tomatoes · 5'))).toBe(true);
  expect(lintVideoFrame(trace!)).toEqual([]);
});

it('renders a story in sequential boards and animates the whiteboard stroke independently', async () => {
  const { storyBoardIndex } = await import('./studioVideoDiagram.js');
  expect([0, 2.2, 4.4, 6].map(time => storyBoardIndex(time, 6, 3))).toEqual([0, 1, 2, 2]);
  const story = renderStyleFixture('whiteboard-story', flowFixture, true, true);
  const animation = renderStyleFixture('whiteboard', flowFixture, true, true);
  expect(story.trace!.elements.filter(element => element.kind === 'icon').map(element => element.name)).toEqual(['Water valve']);
  expect(animation.trace!.elements.filter(element => element.kind === 'icon')).toHaveLength(3);
});

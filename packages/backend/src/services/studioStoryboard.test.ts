import { createCanvas } from '@napi-rs/canvas';
import { createHash } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import { mediaRequest, type Scene, type VideoRequest, videoStyle } from './studioMediaTypes.js';
import { planVideoStoryboard, storyboardDurations } from './studioStoryboard.js';
import { drawVideoFrame, revealTime } from './studioVideoStyles.js';

const chat = vi.hoisted(() => vi.fn());
vi.mock('./ai/index.js', () => ({ callChatCompletionStream: chat }));

const scene: Scene = {
  title: 'How traffic reaches a pod', visual: 'Trace the ingress route through the Service and into a selected pod.',
  labels: ['Services', 'Pods'], animation: 'chart', values: [2, 6], transition: 'match', duration: 8, references: [1],
  turns: [{ speaker: 0, text: 'Two Services deliver traffic to six Pods.' }],
  direction: { composition: 'split', environment: 'grid', camera: 'track', headline: 'top', palette: 'warm', subject: 'Kubernetes routing',
    objects: [{ label: 'Service', kind: 'network', reveal: 0, mention: 'Service' }, { label: 'Pod', kind: 'container', reveal: 0.65, mention: 'Pods' }] },
};
const evidence = [{ sourceId: 'source1', name: 'Kubernetes lab.txt', text: 'There are 2 Services and 6 Pods.' }];

function request(style: VideoRequest['style'], seed = 42) {
  const parsed = mediaRequest.parse({ type: 'video-overview', style, seed, duration: 15, aspect: '9:16' });
  if (parsed.type !== 'video-overview') throw new Error('Expected Video Overview');
  return parsed;
}

function frameHash(style: VideoRequest['style'], seed: number, time: number) {
  const canvas = createCanvas(360, 640);
  drawVideoFrame(canvas.getContext('2d'), scene, request(style, seed), time, 360, 640);
  return createHash('sha256').update(canvas.toBuffer('image/png')).digest('hex');
}

beforeEach(() => chat.mockReset());

it('uses the model outline to allocate uneven scene lengths and preserves total time', () => {
  expect(storyboardDurations(15, [1, 3, 2])).toEqual([4, 6, 5]);
  const extended = storyboardDurations(600, Array(40).fill(2));
  expect(extended.reduce((n, duration) => n + duration, 0)).toBe(600);
  expect(extended.every(duration => duration >= 3)).toBe(true);
});

it('stores sourced visual directions, respects title overrides, and omits unsupported chart values', async () => {
  const answers = [
    { outline: [{ title: 'Kubernetes', focus: 'Show the Service select ready pods', weight: 1 }, { title: 'Pods', focus: 'Traffic reaches its destination', weight: 3 }] },
    { scenes: [scene, { ...scene, values: [6, 2] }] },
  ];
  chat.mockImplementation(async function* () { yield JSON.stringify(answers.shift()); });
  const result = await planVideoStoryboard({ ...request('reference'), openingTitle: 'From Services to Pods', closingTitle: 'Traffic reaches ready Pods' },
    evidence, new AbortController().signal, async () => {});
  expect(result.map(item => item.duration)).toEqual([5, 10]);
  expect(result.map(item => item.title)).toEqual(['From Services to Pods', 'Traffic reaches ready Pods']);
  expect(result[0].direction?.objects[1].kind).toBe('container');
  expect(result[0].values).toEqual([2, 6]);
  expect(result[1].animation).toBe('flow');
  expect(result[1].values).toEqual([]);
  expect(chat.mock.calls[0][0][1].content).toContain('Generation seed: 42');
});

it('times a visual reveal to a matching spoken cue and uses the planned beat without speech', () => {
  const object = scene.direction!.objects[1];
  expect(revealTime(object, [{ start: 1.2, end: 2.2, text: 'Traffic reaches six pods.' }], 8)).toBe(1.2);
  expect(revealTime(object, [], 8)).toBe(5.2);
});

it('separates all eight styles and reproduces a frame with the same style, storyboard, and seed', () => {
  const hashes = videoStyle.options.map(style => frameHash(style, 42, 4));
  expect(new Set(hashes).size).toBe(8);
  expect(frameHash('reference', 42, 4)).toBe(frameHash('reference', 42, 4));
  expect(frameHash('reference', 107, 4)).not.toBe(frameHash('reference', 42, 4));
  expect(frameHash('reference', 42, 6)).not.toBe(frameHash('reference', 42, 4));
});

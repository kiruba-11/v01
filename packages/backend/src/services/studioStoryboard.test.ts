import { createCanvas } from '@napi-rs/canvas';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mediaRequest, resolveVideoRequest, type Scene, type VideoRequest, videoStyle } from './studioMediaTypes.js';
import { planVideoStoryboard, selectVideoStyle, storyboardDurations } from './studioStoryboard.js';
import { drawVideoFrame, prepareVideoScene, revealTime } from './studioVideoStyles.js';
import { activeCharacterBeat, characterIdentity, characterPose, defaultCharacterDirection } from './studioCharacters.js';
import { localNarrationIssues, mentionsVideoProduction, prepareVideoNarration, savedLesson, videoNarrationDigest } from './studioVideoNarration.js';

import { directStudioCreation, resolveCreativeMedia, StudioClarification, StudioPreviewExpired } from './studioCreativeDirector.js';
import { studioBriefSchema, studioDirection } from './studioCreativeBrief.js';

const chat = vi.hoisted(() => vi.fn());
vi.mock('./ai/index.js', () => ({ callChatCompletionStream: chat }));

const scene: Scene = {
  title: 'How traffic reaches a pod', visual: 'Trace the ingress route through the Service and into a selected pod.',
  labels: ['Services', 'Pods'], animation: 'chart', values: [2, 6], transition: 'match', duration: 8, references: [1],
  turns: [{ speaker: 0, text: 'Two Services deliver traffic to six Pods.' }],
  direction: { composition: 'split', environment: 'grid', camera: 'track', headline: 'top', palette: 'warm', subject: 'Kubernetes routing',
    objects: [{ label: 'Service', icon_description: 'network', kind: 'network', reveal: 0, mention: 'Service' }, { label: 'Pod', icon_description: 'container', kind: 'container', reveal: 0.65, mention: 'Pods' }] },
};
const evidence = [{ sourceId: 'source1', name: 'Kubernetes lab.txt', text: 'There are 2 Services and 6 Pods.' }];

function request(style: VideoRequest['style'], seed = 42) {
  const parsed = mediaRequest.parse({ type: 'video-overview', style, seed, duration: 15, aspect: '9:16' });
  if (parsed.type !== 'video-overview') throw new Error('Expected Video Overview');
  return resolveVideoRequest(parsed);
}

function frameHash(style: VideoRequest['style'], seed: number, time: number) {
  const canvas = createCanvas(360, 640);
  const settings = request(style, seed);
  drawVideoFrame(canvas.getContext('2d'), scene, settings, time, 360, 640, 0, [], undefined, 'match',
    prepareVideoScene(scene, settings, 0, true));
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
  const narration = [
    { number: 1, turns: [{ speaker: 0, text: 'The lab contains two Services that provide stable network endpoints.' }], references: [1] },
    { number: 2, turns: [{ speaker: 0, text: 'The cluster contains six Pods. Services can direct incoming requests to the Pods selected by their labels.' }], references: [1] },
  ];
  const answers = [
    { outline: [{ title: 'Services', focus: 'Explain stable service endpoints', weight: 1 }, { title: 'Pods', focus: 'Explain selected pods', weight: 3, keywords: ['labels'] }] },
    { narration }, { checks: [{ number: 1, issues: [] }, { number: 2, issues: [] }] },
    { scenes: [{ ...scene, turns: [{ speaker: 0, text: 'The shot opens on the visual effects.' }] }, { ...scene, values: [6, 2] }] },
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
  expect(result.map(item => item.turns)).toEqual(narration.map(item => item.turns));
  expect(result[1].lesson).toMatchObject({ topic: 'Pods', keywords: ['labels'], estimatedNarrationSeconds: expect.any(Number) });
  expect(chat.mock.calls[0][0][1].content).toContain('Generation seed: 42');
  expect(chat.mock.calls[1][0][1].content).not.toMatch(/paper collage|camera|transition/);
  expect(chat.mock.calls[3][0][1].content).toContain(narration[0].turns[0].text);
});

it('rewrites production commentary and unsupported claims before returning narration', async () => {
  const settings = request('cinematic');
  const parts = [savedLesson({ ...scene, duration: 6 }, settings, 0), savedLesson({ ...scene, title: 'Pods', duration: 9 }, settings, 1)];
  const turn = (number: number, text: string) => ({ number, turns: [{ speaker: 0, text }], references: [1] });
  const drafts = [
    turn(1, 'This scene shows an animated diagram and the camera zooms in.'),
    turn(2, 'Kubernetes always runs a million Pods on every worker node.'),
  ];
  const clean = [
    turn(1, 'A Service is a stable endpoint for traffic sent to a set of Pods.'),
    turn(2, 'The lab runs six Pods. Its two Services provide stable addresses that clients can use when sending requests.'),
  ];
  const answers = [
    { checks: [{ number: 2, issues: ['The source reports six Pods, rather than a million.'] }] },
    { narration: clean },
    { checks: [{ number: 1, issues: [] }, { number: 2, issues: [] }] },
  ];
  chat.mockImplementation(async function* () { yield JSON.stringify(answers.shift()); });
  const result = await prepareVideoNarration(parts, evidence, settings, new AbortController().signal, drafts);
  expect(result).toEqual(clean);
  expect(chat.mock.calls[1][0][1].content).toContain('Production commentary');
  expect(chat.mock.calls[1][0][1].content).toContain('reports six Pods');
});

it('does not confuse source subject matter with self-referential production commentary', () => {
  expect(mentionsVideoProduction('A reusable prompt library stores instructions that you can customize for later tasks.')).toBe(false);
  expect(mentionsVideoProduction('A camera pan rotates the camera horizontally, changing which objects appear in frame.')).toBe(false);
  expect(mentionsVideoProduction('In this animation, the different steps are shown.')).toBe(true);
  expect(mentionsVideoProduction('As you can see in this video, the process is simple.')).toBe(true);
  const settings = request('motion');
  const lesson = savedLesson(scene, settings, 0);
  expect(localNarrationIssues([lesson], [{ number: 1, turns: [{ speaker: 0, text: 'Welcome.' }], references: [] }], settings)).toHaveLength(1);
  expect(videoNarrationDigest([{ ...scene, visual: 'New art directions' }], settings)).toBe(videoNarrationDigest([scene], settings));
  expect(videoNarrationDigest([{ ...scene, turns: [{ speaker: 0, text: 'Edited voiceover.' }] }], settings)).not.toBe(videoNarrationDigest([scene], settings));
});

it('preserves the existing speech when only one scene’s visuals are regenerated', async () => {
  const saved = { ...scene, lesson: { topic: 'Routing', objective: 'Explain the Service endpoint', keywords: ['Service'] } };
  chat.mockImplementation(async function* () { yield JSON.stringify({ scenes: [{ ...scene, turns: [{ speaker: 0, text: 'Unapproved narration' }] }] }); });
  const [revised] = await planVideoStoryboard(request('stickman'), evidence, new AbortController().signal, async () => {}, 0, [saved]);
  expect(revised.turns).toEqual(saved.turns);
  expect(revised.lesson?.topic).toBe(saved.lesson.topic);
  expect(chat).toHaveBeenCalledTimes(1);
});

it('rejects a script that still describes production after both repair attempts', async () => {
  const settings = request('motion');
  const part = savedLesson(scene, settings, 0);
  const narration = [{ number: 1, turns: [{ speaker: 0, text: 'In this animation, the camera pans to reveal the first diagram.' }], references: [1] }];
  chat.mockImplementation(async function* () { yield JSON.stringify({ narration }); });
  await expect(prepareVideoNarration([part], evidence, settings, new AbortController().signal, narration))
    .rejects.toThrow('did not pass the lesson checks');
  expect(chat).toHaveBeenCalledTimes(2);
});

it('times a visual reveal to a matching spoken cue and uses the planned beat without speech', () => {
  const object = scene.direction!.objects[1];
  expect(revealTime(object, [{ start: 1.2, end: 2.2, text: 'Traffic reaches six pods.' }], 8)).toBe(1.2);
  expect(revealTime(object, [], 8)).toBe(5.2);
});

it('separates all defined styles and reproduces a frame with the same style, storyboard, and seed', () => {
  const hashes = videoStyle.options.map(style => frameHash(style, 42, 4));
  expect(new Set(hashes).size).toBe(videoStyle.options.length);
  expect(frameHash('reference', 42, 4)).toBe(frameHash('reference', 42, 4));
  expect(frameHash('reference', 107, 4)).not.toBe(frameHash('reference', 42, 4));
  expect(frameHash('reference', 42, 6)).not.toBe(frameHash('reference', 42, 4));
});

it('asks Arivu for a choice only in Auto Select and leaves a manual style unchanged', async () => {
  const signal = new AbortController().signal;
  chat.mockImplementation(async function* () { yield '{"style":"educational","reason":"The notebook explains a technical workflow."}'; });
  const manual = request('stickman');
  await expect(selectVideoStyle(manual, evidence, signal)).resolves.toBeUndefined();
  expect(chat).not.toHaveBeenCalled();
  const automatic = { ...manual, style: 'auto' as const };
  const choice = await selectVideoStyle(automatic, evidence, signal);
  expect(choice?.style).toBe('educational');
  expect(resolveVideoRequest(automatic, choice?.style).style).toBe('educational');
  expect(resolveVideoRequest(manual, choice?.style).style).toBe('stickman');
});

it('keeps per-role identity stable and changes joints as characters walk and react', () => {
  expect(characterIdentity(42, 'guide', 'color')).toEqual(characterIdentity(42, 'guide', 'color'));
  expect(characterIdentity(42, 'guide', 'color').outfit).not.toBe(characterIdentity(42, 'learner', 'color').outfit);
  expect(characterIdentity(42, 'guide', 'ink').outfit).not.toBe(characterIdentity(42, 'guide', 'color').outfit);
  expect(characterPose('walk', 0.2, 1).toes).not.toEqual(characterPose('walk', 0.65, 1).toes);
  expect(characterPose('point', 1, 1).hands).not.toEqual(characterPose('listen', 1, 1).hands);
  const [actor] = defaultCharacterDirection(scene);
  const resolve = (beat: typeof actor.beats[number]) => revealTime(beat, [{ start: 4, end: 5, text: 'The Service receives traffic' }], 8);
  expect(activeCharacterBeat(actor, 3.5, resolve).beat.action).toBe('explain');
  expect(activeCharacterBeat(actor, 4.25, resolve).beat.action).toBe('explain');
  expect(activeCharacterBeat({ ...actor, beats: [{ action: 'point', expression: 'happy', reveal: 0.9, mention: 'Service' }] }, 4.25, resolve).beat.action).toBe('point');
});


describe('creative direction', () => {
  const slides = mediaRequest.parse({ type: 'slide-deck', count: 10, style: 'professional', density: 'balanced' });
  const brief = studioBriefSchema.parse({ description: 'Make a 15-slide technical deck on routing, with minimal text.',
    advanced: 'Explain packet flow and cite the reference.', preferences: { Font: 'Serif', Layout: 'Visuals on the left' } });
  const input = { userId: 'owner', notebookId: 'notebook', tool: 'slide-deck', settings: slides, brief,
    evidence: [{ sourceId: 'source', name: 'Routing notes', text: 'Each Service targets Pods selected by labels.' }],
    signal: new AbortController().signal };

  beforeEach(() => { vi.stubEnv('JWT_SECRET', 'studio-test-signing-secret'); });

  afterEach(() => { vi.unstubAllEnvs(); });

  it('keeps both the original brief and the approved plan while applying only supported production options', async () => {
    chat.mockImplementation(async function* () {
      yield JSON.stringify({ status: 'ready', plan: {
        topic: 'Service routing', audience: 'Engineering leads', style: 'Technical', length: '15 slides',
        structure: ['Service selectors', 'Packet flow'], content: 'Cite the given source', direction: 'Use diagrams',
        options: { count: 15, density: 'concise', style: 'technical', duration: 300, slideFont: 'unsupported', sourceIds: 'overwrite' },
      } });
    });
    const result = await directStudioCreation(input);
    expect(result?.creative.brief).toEqual(brief);
    expect(result?.creative.plan.options).toEqual({ count: 15, density: 'concise', style: 'technical', slideFont: 'serif', slideLayout: 'visual-left' });
    expect(resolveCreativeMedia(slides, result?.creative.plan.options ?? {})).toMatchObject({ type: 'slide-deck', count: 15, slideFont: 'serif', sourceIds: [] });
    expect(studioDirection(result?.creative)).toContain(brief.advanced);
    expect(chat.mock.calls[0][0][1].content).toContain(input.evidence[0].text);
    const approved = await directStudioCreation({ ...input, token: result?.token });
    expect(approved?.creative.plan).toEqual(result?.creative.plan);
    await expect(directStudioCreation({ ...input, userId: 'other', token: result?.token })).rejects.toBeInstanceOf(StudioPreviewExpired);
    await expect(directStudioCreation({ ...input, brief: { ...brief, description: 'Changed brief' }, token: result?.token })).rejects.toBeInstanceOf(StudioPreviewExpired);
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it('returns an actionable clarification and skips the AI when no brief is provided', async () => {
    const question = { status: 'clarify', question: 'Which part of routing should this deck cover?', suggestions: ['Service selectors'] };
    chat.mockImplementation(async function* () { yield JSON.stringify(question); });
    await expect(directStudioCreation(input)).rejects.toMatchObject({ details: question });
    await expect(directStudioCreation(input)).rejects.toBeInstanceOf(StudioClarification);
    chat.mockClear();
    expect(await directStudioCreation({ ...input, brief: undefined })).toBeUndefined();
    expect(chat).not.toHaveBeenCalled();
  });

  it('keeps explicit scene count when a newly requested duration would make scenes too short', () => {
    const video = mediaRequest.parse({ type: 'video-overview', duration: 120, sceneCount: 20, style: '3d', aspect: '16:9' });
    expect(resolveCreativeMedia(video, { duration: 30, aspect: '9:16', subtitleStyle: 'minimal' })).toMatchObject({
      duration: 120, sceneCount: 20, aspect: '9:16', subtitleStyle: 'minimal',
    });
  });
});

it('requires each infographic datum to match its named value in the voiceover', async () => {
  const { chartMatchesNarration } = await import('./studioVideoScene.js');
  const labels = ['Herbs', 'Tomatoes', 'Greens'];
  const script = 'Herbs received two cycles. Tomatoes received 5 cycles. Greens received three cycles.';
  expect(chartMatchesNarration(labels, [2, 5, 3], script)).toBe(true);
  expect(chartMatchesNarration(labels, [5, 2, 3], script)).toBe(false);
  expect(chartMatchesNarration(labels, [2, 5, 3], 'Tomatoes received five cycles.')).toBe(false);
});

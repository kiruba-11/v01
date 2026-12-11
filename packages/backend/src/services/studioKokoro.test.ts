import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildVideoCaptions, kokoroConfiguration } from './studioKokoro.js';
import { mediaRequest, resolveVideoRequest, type Scene } from './studioMediaTypes.js';
import { ffprobePath, runStudioProcess, validateStudioMedia } from './studioProcess.js';
import { renderVideo } from './studioVideo.js';

describe('Studio Kokoro narration', () => {
  it('keeps sentence boundaries and lays out long clauses without overlapping or dropping text', () => {
    const first = 'The soil sensor reads moisture in the bed, then the controller opens the water valve for that bed.';
    const last = 'Water reaches the roots.';
    const cues = buildVideoCaptions([{ text: first, start: 0, end: 5 }, { text: last, start: 5.25, end: 7 }]);
    expect(cues.map(cue => cue.text.replace(/\n/g, ' '))).toEqual([
      'The soil sensor reads moisture in the bed,', 'then the controller opens the water valve for that bed.', last,
    ]);
    expect(cues[0].end).toBe(cues[1].start);
    expect(cues[1].end).toBe(5);
    expect(cues[2].start).toBe(5.25);
    expect(cues[2].end).toBe(7);
    for (const cue of cues) {
      const lines = cue.text.split('\n');
      expect(lines.length).toBeLessThanOrEqual(2);
      expect(lines.every(line => line.length <= 42)).toBe(true);
    }
  });

  it('runs the Python narrator tests without a model', async () => {
    const suite = fileURLToPath(new URL('../../scripts/studio_narrator_test.py', import.meta.url));
    await runStudioProcess(process.env.STUDIO_KOKORO_PYTHON || 'python3', [suite], AbortSignal.timeout(10_000));
  });

  it.skipIf(!kokoroConfiguration())('renders a three-sentence video with synchronized AAC narration', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sourcepilot-kokoro-test-'));
    const signal = AbortSignal.timeout(120_000);
    try {
      const request = mediaRequest.parse({ type: 'video-overview', style: 'stickman', duration: 15, aspect: '16:9' });
      if (request.type !== 'video-overview') throw new Error('Expected video settings');
      const scene: Scene = {
        title: 'Garden irrigation', visual: 'A soil sensor controls a water valve.', labels: ['Soil sensor', 'Water valve'],
        animation: 'flow', transition: 'match', duration: 15, values: [], references: [1],
        turns: [{ speaker: 0, text: 'A soil sensor measures moisture near the plant roots. When the soil dries, the controller opens the water valve.' }],
      };
      const close = { ...scene, title: 'Water reaches the roots', duration: 9, turns: [{ speaker: 0, text: 'Water flows through the supply line to soak the roots.' }] };
      await renderVideo([scene, close], resolveVideoRequest(request), true, dir, dir, dir, signal, async () => {});
      const media = await validateStudioMedia(path.join(dir, 'overview.mp4'), 'mp4', true, signal);
      const audio = media.streams.find(stream => stream.codec_type === 'audio');
      const video = media.streams.find(stream => stream.codec_type === 'video');
      expect(audio?.codec_name).toBe('aac');
      expect(video).toMatchObject({ width: 1280, height: 720 });
      expect(Math.abs(Number(audio?.duration) - Number(video?.duration))).toBeLessThan(0.1);
      const recordings = JSON.parse(await fs.readFile(path.join(dir, 'kokoro-timeline.json'), 'utf8')) as
        { timeline: unknown[]; duration: number }[];
      expect(recordings.flatMap(recording => recording.timeline)).toHaveLength(3);
      expect(Number(video?.duration)).toBeCloseTo(recordings.reduce((sum, recording) => sum + recording.duration, 0), 2);
      const rate = await runStudioProcess(ffprobePath(), ['-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'stream=r_frame_rate', '-of', 'csv=p=0', 'overview.mp4'], signal, { cwd: dir });
      expect(rate.trim()).toBe('24/1');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }, 130_000);
});

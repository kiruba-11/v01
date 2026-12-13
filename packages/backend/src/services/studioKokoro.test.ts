import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { buildVideoCaptions, kokoroConfiguration, narrateVideo } from './studioKokoro.js';
import { mediaRequest, resolveVideoRequest, type Scene } from './studioMediaTypes.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ffmpeg } from './studioAudio.js';
import { ffmpegPath, ffprobePath, runStudioProcess, validateStudioMedia } from './studioProcess.js';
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

  it.skipIf(!kokoroConfiguration())('exports a full HD High-profile MP4 with synchronized, normalized narration and ducked music', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sourcepilot-kokoro-test-'));
    const signal = AbortSignal.timeout(120_000);
    try {
      const music = path.join(dir, 'music sample.wav');
      await ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000:duration=2', music], dir, signal);
      vi.stubEnv('STUDIO_VIDEO_MUSIC_PATH', music);
      const request = mediaRequest.parse({ type: 'video-overview', style: 'stickman', duration: 15, aspect: '16:9',
        references: true, music: true, effects: true });
      if (request.type !== 'video-overview') throw new Error('Expected video settings');
      const scene: Scene = {
        title: 'Garden irrigation', visual: 'A soil sensor controls a water valve.', labels: ['Soil sensor', 'Water valve'],
        animation: 'flow', transition: 'match', duration: 15, values: [], references: [1],
        turns: [{ speaker: 0, text: 'A soil sensor measures moisture near the plant roots. When the soil dries, the controller opens the water valve.' }],
      };
      const close = { ...scene, title: 'Water reaches the roots', duration: 9, turns: [{ speaker: 0, text: 'Water flows through the supply line to soak the roots.' }] };
      await renderVideo([scene, close], resolveVideoRequest(request), true, dir, dir, dir, signal, async () => {}, [{ name: 'Irrigation guide' }]);
      const media = await validateStudioMedia(path.join(dir, 'overview.mp4'), 'mp4', true, signal);
      const audio = media.streams.find(stream => stream.codec_type === 'audio');
      const video = media.streams.find(stream => stream.codec_type === 'video');
      expect(audio?.codec_name).toBe('aac');
      expect(video).toMatchObject({ width: 1920, height: 1080 });
      expect(Math.abs(Number(audio?.duration) - Number(video?.duration))).toBeLessThan(0.1);
      const recordings = JSON.parse(await fs.readFile(path.join(dir, 'kokoro-timeline.json'), 'utf8')) as
        { timeline: unknown[]; duration: number }[];
      expect(recordings.flatMap(recording => recording.timeline)).toHaveLength(3);
      expect(Number(video?.duration)).toBeCloseTo(recordings.reduce((sum, recording) => sum + recording.duration, 3), 2);
      const probe = await runStudioProcess(ffprobePath(), ['-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'stream=r_frame_rate,profile,pix_fmt', '-of', 'json', 'overview.mp4'], signal, { cwd: dir });
      expect(JSON.parse(probe).streams[0]).toMatchObject({ r_frame_rate: '24/1', profile: 'High', pix_fmt: 'yuv420p' });
      const file = await fs.readFile(path.join(dir, 'overview.mp4'));
      expect(file.indexOf('moov')).toBeGreaterThan(0);
      expect(file.indexOf('moov')).toBeLessThan(file.indexOf('mdat'));
      const { stderr } = await promisify(execFile)(ffmpegPath(), ['-hide_banner', '-i', 'overview.mp4',
        '-vn', '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-'], { cwd: dir, signal });
      const measured = JSON.parse(stderr.slice(stderr.lastIndexOf('{'), stderr.lastIndexOf('}') + 1));
      expect(Math.abs(Number(measured.input_i) + 16)).toBeLessThan(1.5);
      expect(Number(measured.input_tp)).toBeLessThan(-0.5);
    } finally {
      vi.unstubAllEnvs();
      await fs.rm(dir, { recursive: true, force: true });
    }
  }, 130_000);
});

it.skipIf(!kokoroConfiguration() || kokoroConfiguration()?.lang !== 'en-us')('renders character dialogue with Kokoro voices and an RMS envelope', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sourcepilot-kokoro-dialogue-'));
  vi.stubEnv('STUDIO_KOKORO_CHARACTER_VOICES', 'af_sarah,am_adam');
  try {
    const scenes = [{ turns: [{ speaker: 0, text: 'The sensor reads moisture.' }, { speaker: 1, text: 'What opens the valve?' }] }] as Scene[];
    const [recording] = await narrateVideo(scenes, dir, dir, AbortSignal.timeout(75_000), true);
    expect(recording.timeline.map(cue => cue.speaker)).toEqual([0, 1]);
    expect(recording.rms?.some(sample => sample > 0.1)).toBe(true);
    expect(recording.rms?.[Math.ceil(recording.timeline[0].end * 24) + 1]).toBe(0);
  } finally {
    vi.unstubAllEnvs();
    await fs.rm(dir, { recursive: true, force: true });
  }
}, 80_000);

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { flowFixture } from './__fixtures__/studioVideoContactFixtures.js';
import { mediaRequest, resolveVideoRequest } from './studioMediaTypes.js';
import { validateStudioMedia } from './studioProcess.js';
import { renderVideo } from './studioVideo.js';

it('renders ordered 540p scenes with the 2D fallback and reuses both cached clips', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sourcepilot-render-test-'));
  const signal = AbortSignal.timeout(25_000);
  vi.stubEnv('STUDIO_VIDEO_ISOMETRIC', 'off');
  vi.stubEnv('STUDIO_VIDEO_SCENE_CONCURRENCY', '2');
  try {
    const request = mediaRequest.parse({ type: 'video-overview', style: '3d', duration: 15, aspect: '9:16',
      resolution: '540p', fps: 25, crf: 23, references: false, narrationEnabled: false });
    if (request.type !== 'video-overview') throw new Error('Expected video settings');
    const scenes = [{ ...flowFixture, duration: 1 }, { ...flowFixture, duration: 1.5, title: 'Water reaches roots' }];
    const stages: { percent: number; label: string }[] = [];
    const progress = async (percent: number, label: string) => { stages.push({ percent, label }); };
    await renderVideo(scenes, resolveVideoRequest(request), false, dir, dir, dir, signal, progress);
    const originals = (await fs.readdir(dir)).filter(name => name.endsWith('-flat.mp4'));
    expect(originals).toHaveLength(2);
    expect(await fs.readFile(path.join(dir, 'scenes.txt'), 'utf8')).toBe("file 'scene-0.mp4'\nfile 'scene-1.mp4'\n");
    const result = await validateStudioMedia(path.join(dir, 'overview.mp4'), 'mp4', false, signal);
    expect(result.duration).toBeCloseTo(2.52, 2);
    expect(result.streams[0]).toMatchObject({ width: 540, height: 960 });
    stages.length = 0;
    await renderVideo(scenes, resolveVideoRequest(request), false, dir, dir, dir, signal, progress);
    expect(stages.filter(stage => stage.label.startsWith('Reused scene'))).toHaveLength(2);
    expect(stages.map(stage => stage.percent)).toEqual([50, 70, 89, 93]);
  } finally {
    vi.unstubAllEnvs();
    await fs.rm(dir, { recursive: true, force: true });
  }
}, 30_000);

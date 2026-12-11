import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mediaRequest, resolveVideoRequest, videoStyle, type Scene } from '../src/services/studioMediaTypes.js';
import { ffmpeg } from '../src/services/studioAudio.js';
import { renderVideo } from '../src/services/studioVideo.js';

const output = fileURLToPath(new URL('../../frontend/public/studio-styles/', import.meta.url));
const scene: Scene = {
  title: 'How watering works', visual: 'A guide shows a learner where the soil sensor and valve fit in an irrigation system.',
  labels: ['Soil sensor', 'Water valve', 'Supply line'], animation: 'flow', transition: 'match', duration: 3, values: [], references: [],
  turns: [{ speaker: 0, text: 'The soil sensor tells the valve when the garden needs water.' }],
  direction: {
    composition: 'sequence', environment: 'landscape', camera: 'track', headline: 'top', palette: 'earth', subject: 'From sensor to valve',
    objects: [{ label: 'Soil sensor', kind: 'tool', reveal: 0.05 }, { label: 'Water valve', kind: 'container', reveal: 0.32 },
      { label: 'Supply line', kind: 'network', reveal: 0.62 }],
    characters: [
      { role: 'guide', position: 'left', beats: [
        { action: 'point', expression: 'happy', reveal: 0 },
        { action: 'hand-off', expression: 'happy', reveal: 0.38 },
      ] },
      { role: 'learner', position: 'right', beats: [
        { action: 'listen', expression: 'curious', reveal: 0 },
        { action: 'celebrate', expression: 'surprised', reveal: 0.51 },
      ] },
    ],
  },
};

await fs.mkdir(output, { recursive: true });
for (const style of videoStyle.options) {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'sourcepilot-video-preview-'));
  try {
    const settings = mediaRequest.parse({ type: 'video-overview', duration: 15, style, aspect: '16:9', seed: 19,
      narrationEnabled: false, subtitles: false, references: false, complexity: 'balanced', reviewStoryboard: false });
    if (settings.type !== 'video-overview') throw new Error('Expected video settings');
    const signal = AbortSignal.timeout(60000);
    const chart = { ...scene, title: 'Watering cycles by bed', labels: ['Herbs', 'Tomatoes', 'Greens'], values: [2, 5, 3], animation: 'chart' as const };
    if (style === 'infographic') chart.visual = 'Illustrative sample counts for three garden beds.';
    await renderVideo([style === 'infographic' ? chart : scene], resolveVideoRequest(settings), false, work, work, work, signal, async () => {});
    await ffmpeg(['-i', 'overview.mp4', '-vf', 'scale=480:-2,fps=18', '-an', '-c:v', 'libx264', '-crf', '30', '-threads', '2',
      '-movflags', '+faststart', path.join(output, style + '.mp4')], work, signal);
    await ffmpeg(['-ss', '1.75', '-i', 'overview.mp4', '-vf', 'scale=480:-2', '-frames:v', '1', '-q:v', '4',
      path.join(output, style + '.jpg')], work, signal);
    console.log('Generated Studio preview for', style);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

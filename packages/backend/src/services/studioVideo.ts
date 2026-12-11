import { createCanvas, loadImage, type Image } from '@napi-rs/canvas';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ffmpegPath } from './studioProcess.js';
import { concatMedia, ffmpeg, mediaDigest, mixNarration, type Cue } from './studioAudio.js';
import { buildVideoCaptions, narrateVideo } from './studioKokoro.js';
import { drawVideoFrame } from './studioVideoStyles.js';
import { localNarrationIssues, savedLesson } from './studioVideoNarration.js';
import type { Scene, ResolvedVideoRequest } from './studioMediaTypes.js';

const FPS = 24;

function dimensions(request: ResolvedVideoRequest, short: number) {
  const long = Math.round(short * 16 / 9);
  return { width: request.aspect === '16:9' ? long : short, height: request.aspect === '9:16' ? long : short };
}

async function sceneImage(scene: Scene, assetDir: string): Promise<Image | undefined> {
  if (!scene.asset) return;
  try { return await loadImage(path.join(assetDir, scene.asset + '.png')); } catch { return; }
}

export async function previewVideoScene(scene: Scene, request: ResolvedVideoRequest, index: number, assetDir: string) {
  const { width, height } = dimensions(request, 300);
  const canvas = createCanvas(width, height);
  drawVideoFrame(canvas.getContext('2d'), scene, request, scene.duration * 0.48, width, height, index, [], await sceneImage(scene, assetDir));
  return canvas.encode('png');
}

async function encodeScene(file: string, scene: Scene, request: ResolvedVideoRequest, index: number, cues: Cue[], incoming: Scene['transition'],
  assetDir: string, signal: AbortSignal) {
  const { width, height } = dimensions(request, request.resolution === '1080p' ? 1080 : 720);
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const image = await sceneImage(scene, assetDir);
  const deadline = AbortSignal.timeout(180_000);
  signal = AbortSignal.any([signal, deadline]);
  const encoder = spawn(ffmpegPath(), [
    '-y', '-hide_banner', '-loglevel', 'error', '-f', 'rawvideo', '-pixel_format', 'rgba',
    '-video_size', `${width}x${height}`, '-framerate', String(FPS), '-i', 'pipe:0',
    '-an', '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-crf', '23',
    '-pix_fmt', 'yuv420p', '-g', String(FPS * 2), file,
  ], { signal, stdio: ['pipe', 'ignore', 'pipe'] });
  let errors = '';
  encoder.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4000); });
  const completed = once(encoder, 'close');
  const stopped = new AbortController();
  void completed.then(() => stopped.abort(), () => stopped.abort());
  const writable = AbortSignal.any([stopped.signal, signal]);
  encoder.stdin.on('error', () => {});
  try {
    for (let frame = 0; frame < Math.ceil(scene.duration * FPS - 1e-8); frame++) {
      signal.throwIfAborted();
      if (encoder.stdin.destroyed) throw new Error(errors || 'The video encoder stopped while rendering.');
      drawVideoFrame(ctx, scene, request, frame / FPS, width, height, index, cues, image, incoming);
      const pixels = ctx.getImageData(0, 0, width, height).data;
      if (!encoder.stdin.write(Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength))) {
        try { await once(encoder.stdin, 'drain', { signal: writable }); }
        catch (error) {
          signal.throwIfAborted();
          throw Object.assign(new Error(errors || 'The video encoder stopped while rendering.'), { cause: error });
        }
      } else if (frame % 4 === 0) await setImmediate();
    }
  } catch (error) {
    encoder.kill();
    await completed.catch(() => {});
    throw error;
  } finally {
    encoder.stdin.end();
  }
  const [code] = await completed;
  if (code !== 0) throw new Error(errors || 'The video encoder failed.');
}

export async function renderVideo(scenes: Scene[], request: ResolvedVideoRequest, narration: boolean, dir: string,
  cache: string, assetDir: string, signal: AbortSignal, progress: (percent: number, label: string) => Promise<void>) {
  if (narration && localNarrationIssues(scenes.map((scene, index) => savedLesson(scene, request, index)),
    scenes.map((scene, index) => ({ number: index + 1, turns: scene.turns, references: [] })), request).length) {
    throw new Error('The voiceover requires a source-grounded script check before recording.');
  }
  const clips: string[] = [], tracks: string[] = [], starts: number[] = [];
  if (narration) await progress(49, 'Synthesizing Kokoro narration');
  const recording = narration ? await narrateVideo(scenes, dir, cache, signal) : undefined;
  let duration = 0;
  for (const [index, planned] of scenes.entries()) {
    signal.throwIfAborted();
    const percent = 49 + Math.round(index / scenes.length * 40);
    const voice = recording?.[index];
    const scene = voice ? { ...planned, duration: voice.duration } : planned;
    const cues = voice ? buildVideoCaptions(voice.timeline) : [];
    if (voice) tracks.push(`kokoro-${index}.wav`);
    starts.push(duration);
    duration += scene.duration;
    const incoming = scenes[index - 1]?.transition ?? 'match';
    const key = mediaDigest(['video-v7', scene, request.style, request.characterStyle, request.seed, request.complexity, request.aspect, request.resolution,
      request.animatedText, request.references, request.narrationEnabled, request.intensity, request.subtitles, request.subtitleStyle, request.accentColor, cues, index, incoming]);
    const clip = `scene-${index}.mp4`, rendered = path.join(dir, clip), cached = path.join(cache, key + '.mp4');
    try {
      await fs.copyFile(cached, rendered);
      await progress(percent + 1, `Reusing animation for scene ${index + 1}`);
    } catch {
      await progress(percent + 1, `Animating scene ${index + 1} of ${scenes.length}`);
      try { await encodeScene(rendered, scene, request, index, cues, incoming, assetDir, signal); }
      catch (error) {
        signal.throwIfAborted();
        if (error instanceof Error && error.name === 'TimeoutError') throw new Error(`Rendering scene ${index + 1} timed out.`);
        throw Object.assign(new Error(`Scene ${index + 1} could not render. Review or regenerate “${scene.title}” and retry.`), { cause: error });
      }
      await fs.copyFile(rendered, cached);
    }
    clips.push(clip);
  }
  await progress(93, 'Assembling video and synchronizing sound');
  await concatMedia(clips, 'scenes.txt', 'visuals.mp4', dir, signal);
  if (!tracks.length && !request.music && !request.effects) {
    await ffmpeg(['-i', 'visuals.mp4', '-c:v', 'copy', '-movflags', '+faststart', 'overview.mp4'], dir, signal);
    return;
  }
  if (!tracks.length) {
    await ffmpeg(['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', String(duration), '-c:a', 'pcm_s16le', 'timeline.wav'], dir, signal);
  } else await concatMedia(tracks, 'timeline.txt', 'timeline.wav', dir, signal);
  await mixNarration('timeline.wav', 'mixed.wav', { music: request.music, effects: request.effects, starts, duration }, dir, signal);
  await ffmpeg(['-i', 'visuals.mp4', '-i', 'mixed.wav', '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy',
    '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-ar', '48000', '-c:a', 'aac', '-b:a', '192k', '-t', String(duration), '-movflags', '+faststart', 'overview.mp4'], dir, signal);
}

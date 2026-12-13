import { createCanvas, loadImage, type Image } from '@napi-rs/canvas';
import { randomUUID } from 'node:crypto';
import { createLogger } from '../utils/logger.js';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ffmpegPath } from './studioProcess.js';
import { concatMedia, ffmpeg, mediaDigest, mixVideoAudio, videoMusicPath } from './studioAudio.js';
import { buildVideoCaptions, narrateVideo } from './studioKokoro.js';
import { drawVideoCitations, drawVideoFrame, prepareVideoScene, videoCitationDuration, type VideoCitation } from './studioVideoStyles.js';
import type { Canvas } from './studioVisualAssets.js';
import { studioIconThreshold } from './studioVideoIcons.js';
import { localNarrationIssues, savedLesson } from './studioVideoNarration.js';
import type { Scene, ResolvedVideoRequest } from './studioMediaTypes.js';

const logger = createLogger('studio-video-render');

function sceneConcurrency() {
  const value = Number(process.env.STUDIO_VIDEO_SCENE_CONCURRENCY ?? 2);
  return Number.isInteger(value) && value >= 1 && value <= 4 ? value : 2;
}

function isometricBudget(sceneSeconds: number) {
  const multiplier = Number(process.env.STUDIO_VIDEO_ISOMETRIC_BUDGET ?? 2.5);
  return 2000 + Math.ceil(sceneSeconds * 1000 * (Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 2.5));
}

function dimensions(request: ResolvedVideoRequest, short: number) {
  const long = Math.round(short * 16 / 9);
  return { width: request.aspect === '16:9' ? long : short, height: request.aspect === '9:16' ? long : short };
}

async function sceneImage(scene: Scene, assetDir: string): Promise<Image | undefined> {
  if (!scene.asset) return;
  try { return await loadImage(path.join(assetDir, scene.asset + '.png')); } catch { return; }
}

export async function previewVideoScene(scene: Scene, request: ResolvedVideoRequest, index: number, assetDir: string) {
  const { width, height } = dimensions(request, 540);
  const canvas = createCanvas(width, height);
  drawVideoFrame(canvas.getContext('2d'), scene, request, scene.duration * 0.48, width, height, index, [],
    await sceneImage(scene, assetDir), 'match', prepareVideoScene(scene, request, index, false, true));
  return canvas.encode('png');
}

async function encodeScene(file: string, seconds: number, request: ResolvedVideoRequest, signal: AbortSignal,
  draw: (ctx: Canvas, time: number, width: number, height: number) => void) {
  const { width, height } = dimensions(request, Number.parseInt(request.resolution, 10));
  const fps = request.fps ?? 24;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const deadline = AbortSignal.timeout(180_000);
  signal = AbortSignal.any([signal, deadline]);
  const encoder = spawn(ffmpegPath(), [
    '-y', '-hide_banner', '-loglevel', 'error', '-f', 'rawvideo', '-pixel_format', 'rgba',
    '-video_size', `${width}x${height}`, '-framerate', String(fps), '-i', 'pipe:0',
    '-an', '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-profile:v', 'high', '-crf', String(request.crf ?? 18),
    '-pix_fmt', 'yuv420p', '-g', String(fps * 2), file,
  ], { signal, stdio: ['pipe', 'ignore', 'pipe'] });
  let errors = '';
  encoder.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4000); });
  const completed = once(encoder, 'close');
  const stopped = new AbortController();
  void completed.then(() => stopped.abort(), () => stopped.abort());
  const writable = AbortSignal.any([stopped.signal, signal]);
  encoder.stdin.on('error', () => {});
  try {
    for (let frame = 0; frame < Math.ceil(seconds * fps - 1e-8); frame++) {
      signal.throwIfAborted();
      if (encoder.stdin.destroyed) throw new Error(errors || 'The video encoder stopped while rendering.');
      draw(ctx, frame / fps, width, height);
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

export function collectVideoCitations(scenes: Scene[], sources: readonly { name: string }[]): VideoCitation[] {
  return [...new Set(scenes.flatMap(scene => scene.references))].sort((a, b) => a - b)
    .map(number => ({ number, name: sources[number - 1]?.name }));
}

export async function renderVideo(scenes: Scene[], request: ResolvedVideoRequest, narration: boolean, dir: string,
  cache: string, assetDir: string, signal: AbortSignal, progress: (percent: number, label: string) => Promise<void>, sources: readonly { name: string }[] = []) {
  if (narration && localNarrationIssues(scenes.map((scene, index) => savedLesson(scene, request, index)),
    scenes.map((scene, index) => ({ number: index + 1, turns: scene.turns, references: [] })), request).length) {
    throw new Error('The voiceover requires a source-grounded script check before recording.');
  }
  const music = request.music ? videoMusicPath() : undefined;
  if (request.music && !music) throw new Error('Configure a readable STUDIO_VIDEO_MUSIC_PATH on the server to use background music.');
  const clips: string[] = [], tracks: string[] = [], starts: number[] = [];
  if (narration) await progress(49, 'Synthesizing Kokoro narration');
  const recording = narration ? await narrateVideo(scenes, dir, cache, signal,
    request.style === 'character' || scenes.some(scene => request.creative && scene.direction?.renderStyle === 'character'),
    { fps: request.fps, voice: request.kokoroVoice }) : undefined;
  let duration = 0;
  const tasks = scenes.map((planned, index) => {
    const voice = recording?.[index];
    const fps = request.fps ?? 24;
    const scene = { ...planned, duration: voice?.duration ?? Math.ceil(planned.duration * fps - 1e-8) / fps };
    const cues = voice ? buildVideoCaptions(voice.timeline) : [];
    if (voice) tracks.push(`kokoro-${index}.wav`);
    starts.push(duration);
    duration += scene.duration;
    clips.push(`scene-${index}.mp4`);
    return { scene, voice, cues };
  });
  const abort = new AbortController();
  const renderSignal = AbortSignal.any([signal, abort.signal]);
  let next = 0, done = 0;
  let progressUpdate = Promise.resolve();
  const publish = (label: string) => {
    const percent = 50 + Math.round(++done / scenes.length * 39);
    progressUpdate = progressUpdate.then(() => progress(percent, label));
    return progressUpdate;
  };
  async function renderScene(index: number) {
    renderSignal.throwIfAborted();
    const { scene, voice, cues } = tasks[index];
    const incoming = scenes[index - 1]?.transition ?? 'match';
    const prepared = prepareVideoScene(scene, request, index, false, true);
    const flat = process.env.STUDIO_VIDEO_ISOMETRIC === 'off';
    const key = mediaDigest(['video-v16', prepared.pack, request.motion, request.animateOnTwos, request.transitionStyle,
      studioIconThreshold(), scene, request.style, request.characterStyle, request.seed, request.complexity, request.aspect, request.resolution, request.fps, request.crf,
      request.animatedText, request.letterbox, request.references, request.narrationEnabled, request.intensity, request.subtitles,
      request.subtitleStyle, request.accentColor, cues, voice?.rms, index, incoming]);
    const rendered = path.join(dir, clips[index]);
    const cacheFile = (flatIsometric: boolean) => path.join(cache, key + (flatIsometric && prepared.pack.id === '3d' ? '-flat' : '') + '.mp4');
    const useCache = async (file: string) => {
      try { await fs.copyFile(file, rendered); return true; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return false;
      }
    };
    if (await useCache(cacheFile(flat))) {
      await publish(`Reused scene ${index + 1} of ${scenes.length}`);
      return;
    }
    const image = await sceneImage(scene, assetDir);
    const draw = (flatIsometric: boolean, deadline: AbortSignal) =>
      encodeScene(rendered, scene.duration, request, deadline, (ctx, time, width, height) =>
        drawVideoFrame(ctx, scene, request, time, width, height, index, cues, image, incoming, { ...prepared, flatIsometric }, voice));
    let usedFlat = flat;
    try {
      const timed = prepared.pack.id === '3d' && !flat ? AbortSignal.timeout(isometricBudget(scene.duration)) : undefined;
      try {
        await draw(flat, timed ? AbortSignal.any([renderSignal, timed]) : renderSignal);
      } catch (error) {
        renderSignal.throwIfAborted();
        if (!timed) throw error;
        logger.warn('Isometric scene fell back to 2D', { scene: index + 1, timedOut: timed.aborted });
        usedFlat = true;
        if (!await useCache(cacheFile(true))) await draw(true, renderSignal);
      }
    } catch (error) {
      renderSignal.throwIfAborted();
      if (error instanceof Error && error.name === 'TimeoutError') throw new Error(`Rendering scene ${index + 1} timed out.`);
      throw Object.assign(new Error(`Scene ${index + 1} could not render. Review or regenerate “${scene.title}” and retry.`), { cause: error });
    }
    const target = cacheFile(usedFlat);
    const temporary = target + '.' + randomUUID() + '.tmp';
    try {
      await fs.copyFile(rendered, temporary);
      await fs.rename(temporary, target);
    } finally {
      await fs.rm(temporary, { force: true });
    }
    await publish(`Rendered scene ${index + 1} of ${scenes.length}`);
  }
  await progress(50, 'Rendering scene animations');
  const workers = Array.from({ length: Math.min(sceneConcurrency(), tasks.length) }, async () => {
    try {
      while (next < tasks.length && !renderSignal.aborted) await renderScene(next++);
    } catch (error) {
      abort.abort(error);
      throw error;
    }
  });
  await Promise.allSettled(workers);
  renderSignal.throwIfAborted();
  const citations = request.references ? collectVideoCitations(scenes, sources) : [];
  if (citations.length) {
    await progress(91, 'Rendering source credits');
    const seconds = videoCitationDuration(citations);
    const clip = 'sources.mp4';
    await encodeScene(path.join(dir, clip), seconds, request, signal, (ctx, time, width, height) =>
      drawVideoCitations(ctx, citations, request.style, time, width, height, request.theme, request.accentColor));
    clips.push(clip);
    duration += seconds;
  }
  await progress(93, 'Assembling video and synchronizing sound');
  await concatMedia(clips, 'scenes.txt', 'visuals.mp4', dir, signal);
  const transitions = request.effects ? starts.slice(1).concat(citations.length ? [duration - videoCitationDuration(citations)] : []) : [];
  if (!tracks.length && !music && !transitions.length) {
    await ffmpeg(['-i', 'visuals.mp4', '-c:v', 'copy', '-movflags', '+faststart', 'overview.mp4'], dir, signal);
    return;
  }
  if (!tracks.length) {
    await ffmpeg(['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', String(duration), '-c:a', 'pcm_s16le', 'timeline.wav'], dir, signal);
  } else {
    if (citations.length) {
      await ffmpeg(['-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', String(videoCitationDuration(citations)),
        '-c:a', 'pcm_s16le', 'sources.wav'], dir, signal);
      tracks.push('sources.wav');
    }
    await concatMedia(tracks, 'timeline.txt', 'timeline.wav', dir, signal);
  }
  await mixVideoAudio('timeline.wav', 'mixed.wav', { music, transitions, duration, narration: Boolean(tracks.length) }, dir, signal);
  await ffmpeg(['-i', 'visuals.mp4', '-i', 'mixed.wav', '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy',
    '-ar', '48000', '-c:a', 'aac', '-b:a', '192k', '-t', String(duration), '-movflags', '+faststart', 'overview.mp4'], dir, signal);
}

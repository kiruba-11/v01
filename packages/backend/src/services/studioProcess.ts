import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
let bundledFFmpeg: string | undefined;
try { bundledFFmpeg = require('@ffmpeg-installer/ffmpeg').path; } catch { /* A system FFmpeg can be configured instead. */ }

export const ffmpegPath = () => process.env.STUDIO_FFMPEG || bundledFFmpeg || 'ffmpeg';
export const ffprobePath = () => process.env.STUDIO_FFPROBE || 'ffprobe';
export const studioRoot = () => path.resolve(process.env.STUDIO_MEDIA_DIR || 'generated/studio');

let tools: { audio: boolean; video: boolean } | undefined;
export function renderingTools() {
  if (tools) return tools;
  const encoders = spawnSync(ffmpegPath(), ['-hide_banner', '-encoders'], { encoding: 'utf8', timeout: 3000 });
  const probe = spawnSync(ffprobePath(), ['-version'], { encoding: 'utf8', timeout: 3000 });
  const audio = encoders.status === 0 && probe.status === 0 && Boolean(encoders.stdout?.includes('libmp3lame'));
  const video = encoders.status === 0 && probe.status === 0 && Boolean(encoders.stdout?.includes('libx264') && /\s+aac\s/.test(encoders.stdout));
  return tools = { audio, video };
}

export function runStudioProcess(executable: string, args: string[], signal: AbortSignal, options: { cwd?: string; stdin?: string; timeoutMs?: number } = {}): Promise<string> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const deadline = AbortSignal.timeout(options.timeoutMs ?? 180_000);
    const child = spawn(executable, args, { cwd: options.cwd, signal: AbortSignal.any([signal, deadline]), stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    let errors = '';
    child.stdout.on('data', chunk => { output = (output + chunk).slice(-24000); });
    child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4000); });
    child.stdin.on('error', () => { /* The process exit handler reports failures. */ });
    child.on('error', err => reject(deadline.aborted ? new Error('Media processing timed out.') : err));
    child.on('close', code => code === 0 ? resolve(output) : reject(new Error(errors.trim() || `Media process failed (${code}).`)));
    child.stdin.end(options.stdin);
  });
}

type MediaStream = { codec_type: string; codec_name?: string; duration?: string; width?: number; height?: number };

export async function probeMedia(file: string, signal: AbortSignal) {
  const result = JSON.parse(await runStudioProcess(ffprobePath(), [
    '-v', 'error', '-show_entries', 'format=duration,format_name:stream=codec_type,codec_name,duration,width,height', '-of', 'json', file,
  ], signal)) as { format?: { duration?: string; format_name?: string }; streams?: MediaStream[] };
  return { duration: Number(result.format?.duration), format: result.format?.format_name, streams: result.streams ?? [] };
}

export async function validateStudioMedia(file: string, format: 'mp3' | 'wav' | 'mp4', audioRequired: boolean, signal: AbortSignal) {
  const media = await probeMedia(file, signal);
  const audio = media.streams.find(stream => stream.codec_type === 'audio');
  const video = media.streams.find(stream => stream.codec_type === 'video');
  const expectedAudio = format === 'mp3' ? 'mp3' : format === 'wav' ? 'pcm_s16le' : 'aac';
  if (!Number.isFinite(media.duration) || media.duration <= 0 || !media.format?.split(',').includes(format) ||
      (audioRequired && audio?.codec_name !== expectedAudio) ||
      (format === 'mp4' && (video?.codec_name !== 'h264' || !video.width || !video.height))) {
    throw new Error(`The encoded ${format.toUpperCase()} file did not contain the expected playable streams.`);
  }
  if (format === 'mp4' && audio) {
    const audioDuration = Number(audio.duration);
    const videoDuration = Number(video?.duration);
    if (!Number.isFinite(audioDuration) || !Number.isFinite(videoDuration) || Math.abs(audioDuration - videoDuration) >= 0.1) {
      throw new Error('The encoded video and narration durations did not match.');
    }
  }
  return media;
}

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

export function runStudioProcess(executable: string, args: string[], signal: AbortSignal, options: { cwd?: string; stdin?: string } = {}): Promise<string> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd: options.cwd, signal, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    let errors = '';
    child.stdout.on('data', chunk => { output = (output + chunk).slice(-24000); });
    child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4000); });
    child.stdin.on('error', () => { /* The process exit handler reports failures. */ });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(output) : reject(new Error(errors.trim() || `Media process failed (${code}).`)));
    child.stdin.end(options.stdin);
  });
}

export async function probeMedia(file: string, signal: AbortSignal) {
  const result = JSON.parse(await runStudioProcess(ffprobePath(), [
    '-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', file,
  ], signal));
  return { duration: Number(result.format?.duration), streams: result.streams as { codec_type: string; width?: number; height?: number }[] };
}

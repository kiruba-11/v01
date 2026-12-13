import { statSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger } from '../utils/logger.js';
import { runStudioProcess } from './studioProcess.js';
import type { Scene } from './studioMediaTypes.js';
import type { Cue } from './studioAudio.js';

const logger = createLogger('studio-kokoro');
const worker = fileURLToPath(new URL('../../scripts/studio_narrator.py', import.meta.url));
const isFile = (file?: string) => Boolean(file && statSync(file, { throwIfNoEntry: false })?.isFile());

export function kokoroConfiguration() {
  const { STUDIO_KOKORO_MODEL_PATH: model, STUDIO_KOKORO_VOICES_PATH: voices,
    STUDIO_KOKORO_VOICE: voice, STUDIO_KOKORO_LANG: lang, STUDIO_KOKORO_SPEED: rate } = process.env;
  const speed = Number(rate ?? 1);
  if (!isFile(model) || !isFile(voices) || !voice?.trim() || !lang?.trim() || !Number.isFinite(speed) || speed < 0.5 || speed > 2) return null;
  return { model_path: path.resolve(model!), voices_path: path.resolve(voices!), voice, lang, speed };
}

export function kokoroVoiceOptions(config = kokoroConfiguration()) {
  if (!config) return [];
  const options = (process.env.STUDIO_KOKORO_VOICE_OPTIONS ?? '').split(',').map(voice => voice.trim());
  return [...new Set([config.voice, ...options.filter(voice => /^[a-z]{2}_[a-z0-9_]+$/i.test(voice))])].slice(0, 3);
}

export function kokoroSpeakerVoices() {
  const voices = process.env.STUDIO_KOKORO_CHARACTER_VOICES?.split(',').map(voice => voice.trim()).filter(Boolean) ?? [];
  return [...new Set(voices.filter(voice => /^[a-z]{2}_[a-z0-9_]+$/i.test(voice)))].slice(0, 2);
}

export type VideoVoiceTrack = { duration: number; timeline: (Cue & { speaker?: number })[]; rms?: number[] };

export async function narrateVideo(scenes: Scene[], dir: string, cache: string, signal: AbortSignal, character = false, options: { fps?: number; voice?: string } = {}) {
  const config = kokoroConfiguration();
  if (!config) throw new Error('Configure the Kokoro model, voices, voice, language, and speed (0.5–2.0) on the server.');
  if (options.voice && !kokoroVoiceOptions(config).includes(options.voice)) {
    throw new Error('Choose a Kokoro voice configured on the server.');
  }
  try {
    await runStudioProcess(process.env.STUDIO_KOKORO_PYTHON || 'python3', [worker], signal, {
      cwd: dir,
      stdin: JSON.stringify({ config: { ...config, voice: options.voice ?? config.voice, cache: path.resolve(cache, 'kokoro') }, fps: options.fps ?? 24, scenes: scenes.map(scene => scene.turns),
        speaker_voices: character && scenes.some(scene => scene.turns.some(turn => turn.speaker > 0)) ? kokoroSpeakerVoices() : [], envelope: character }),
      timeoutMs: 900_000,
    });
  } catch (error) {
    signal.throwIfAborted();
    logger.error('Kokoro worker failed', { error: error instanceof Error ? error.message : String(error) });
    throw new Error('Kokoro could not synthesize the video narration. Check the Python installation, model files, voice and language in the server logs.');
  }
  const results = JSON.parse(await fs.readFile(path.join(dir, 'kokoro-timeline.json'), 'utf8')) as VideoVoiceTrack[];
  if (results.length !== scenes.length || !results.some(result => result.timeline.length)) throw new Error('The video script contains no narration to record.');
  return results;
}

function captionLines(text: string): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/u)) {
    const candidate = line ? line + ' ' + word : word;
    if (line && [...candidate].length > 42) {
      lines.push(line);
      line = word;
    } else line = candidate;
  }
  if (line) lines.push(line);
  return lines;
}

export function buildVideoCaptions(timeline: Cue[]): Cue[] {
  return timeline.flatMap(sentence => {
    const lines = captionLines(sentence.text);
    if (lines.length <= 2) return [{ ...sentence, text: lines.join('\n') }];
    const clauses = sentence.text.split(/(?<=[,;:，；：—])\s+|(?<=[，；：])/u);
    const groups = clauses.map(clause => {
      const rows = captionLines(clause);
      if (rows.length <= 2) return rows.join('\n');
      // Keep an unbroken clause on screen, even when its two lines need smaller type.
      const split = Math.ceil(rows.length / 2);
      return [rows.slice(0, split).join(' '), rows.slice(split).join(' ')].join('\n');
    });
    // Kokoro provides sentence audio. Within long sentences, estimate clause boundaries by text length.
    const weights = groups.map(group => [...group.replace(/\s/gu, '')].length);
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    const tokens = (text: string) => text.match(/\S+/gu) ?? [];
    const wordTimings = sentence.words?.length === tokens(sentence.text).length ? sentence.words : undefined;
    let wordOffset = 0;
    let offset = 0;
    return groups.map((text, index) => {
      const start = sentence.start + (sentence.end - sentence.start) * offset / total;
      offset += weights[index];
      const end = index === groups.length - 1 ? sentence.end : sentence.start + (sentence.end - sentence.start) * offset / total;
      const count = tokens(text).length;
      const words = wordTimings?.slice(wordOffset, wordOffset + count);
      wordOffset += count;
      return { text, start: words?.[0]?.start ?? start, end: words?.at(-1)?.end ?? end, words };
    });
  });
}

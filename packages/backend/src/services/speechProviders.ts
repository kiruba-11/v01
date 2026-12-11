import fs from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout } from 'node:timers/promises';
import { runStudioProcess } from './studioProcess.js';

export const speechProviderIds = ['piper', 'kokoro', 'openai-compatible', 'openai-tts', 'elevenlabs', 'espeak'] as const;
export type SpeechProvider = typeof speechProviderIds[number];
type Voice = { id: string; label: string; language?: string };
type SpeechInput = { voice?: string; text: string; model?: string; speed?: number; language?: string; voiceSettings?: Record<string, unknown>; signal?: AbortSignal };
type SpeechAdapter = {
  model: string;
  voices: Voice[];
  format: 'mp3' | 'wav';
  endpoint?: string;
  synthesize: (file: string, input: SpeechInput) => Promise<void>;
};

const openAIVoices = [{ id: 'onyx', label: 'Onyx · masculine' }, { id: 'nova', label: 'Nova · feminine' }, { id: 'alloy', label: 'Alloy · neutral' }];
const elevenVoices = [{ id: 'pNInz6obpgDQGcFmaJgB', label: 'Adam · masculine' }, { id: '21m00Tcm4TlvDq8ikWAM', label: 'Rachel · feminine' }, { id: 'EXAVITQu4vr4xnSDxMaL', label: 'Sarah · feminine' }];
const kokoroVoices = [{ id: 'af_heart', label: 'Heart', language: 'English' }, { id: 'am_michael', label: 'Michael', language: 'English' }, { id: 'hf_alpha', label: 'Alpha', language: 'Hindi' }];
const piperVoices = [{ id: 'en_US-lessac-medium', label: 'Lessac · US English', language: 'English' }, { id: 'en_US-ryan-medium', label: 'Ryan · US English', language: 'English' }];
const localVoices = [{ id: 'm3', label: 'Local voice 1 · masculine' }, { id: 'f3', label: 'Local voice 2 · feminine' }, { id: 'm2', label: 'Local voice 3 · masculine' }];
const languages: Record<string, string> = {
  English: 'en', Hindi: 'hi', Bengali: 'bn', Gujarati: 'gu', Kannada: 'kn', Malayalam: 'ml',
  Marathi: 'mr', Punjabi: 'pa', Tamil: 'ta', Telugu: 'te',
};

function endpoint(value?: string) {
  if (!value) return;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return;
    return url.href.replace(/\/$/, '');
  } catch { return; }
}

function configuredVoices(value: string | undefined, fallback: Voice[], allowedLanguages = false): Voice[] {
  if (!value) return fallback;
  return value.split(',').flatMap(entry => {
    const [id, language] = entry.trim().split('@');
    return /^[\w.-]{1,50}$/.test(id) && (!allowedLanguages || language && Object.prototype.hasOwnProperty.call(languages, language))
      ? [{ id, label: id, language }] : [];
  });
}

class SpeechRequestError extends Error {
  constructor(message: string, readonly retryable: boolean) { super(message); }
}

async function speechResponse(url: string, body: object, auth: Record<string, string>, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const limit = Number(process.env.STUDIO_TTS_TIMEOUT_MS);
  const timeout = Number.isFinite(limit) && limit >= 1000 ? Math.min(limit, 180000) : 90000;
  const stop = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout);
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, {
        method: 'POST', signal: stop, redirect: 'error',
        headers: { 'Content-Type': 'application/json', Accept: 'audio/*', ...auth }, body: JSON.stringify(body),
      });
      if (response.ok) {
        if (!response.body || !/^(audio\/|application\/octet-stream)/i.test(response.headers.get('content-type') ?? '')) {
          await response.body?.cancel();
          throw new SpeechRequestError('The speech endpoint returned a non-audio response. Check that it is a speech endpoint.', false);
        }
        return { response, signal: stop };
      }
      await response.body?.cancel();
      const status = response.status;
      if (status === 401 || status === 403) throw new SpeechRequestError('Speech provider rejected its credentials. Check the server TTS API key.', false);
      if (status === 400 || status === 422) throw new SpeechRequestError('Speech provider rejected the model, voice, or language. Check the server TTS configuration.', false);
      if (status === 404) throw new SpeechRequestError('Speech endpoint was not found. Check the server TTS base URL and model.', false);
      throw new SpeechRequestError(`Speech provider returned HTTP ${status}.`, status === 429 || status >= 500);
    } catch (error) {
      signal?.throwIfAborted();
      if (stop.aborted) throw new Error('Speech generation timed out. Retry or check the speech server.');
      if (error instanceof SpeechRequestError && !error.retryable) throw error;
      if (attempt >= 1) throw error instanceof SpeechRequestError ? error : new Error('Cannot reach the speech provider. Confirm the selected TTS service is running and check its backend URL.');
      await setTimeout(400, undefined, { signal: stop });
    }
  }
}

function bearer(key?: string): Record<string, string> {
  return key ? { Authorization: 'Bearer ' + key } : {};
}

function remoteSpeech(provider: SpeechProvider, input: SpeechInput) {
  const { text, speed = 1, signal } = input;
  if (provider === 'piper') {
    const url = endpoint(process.env.STUDIO_PIPER_BASE_URL);
    if (!url) throw new Error('Set STUDIO_PIPER_BASE_URL to the address of the Piper speech server.');
    return speechResponse(url + '/synthesize', { text, voice: input.voice, length_scale: 1 / speed }, {}, signal);
  }
  if (provider === 'elevenlabs') {
    const key = process.env.ELEVENLABS_API_KEY;
    if (!key) throw new Error('Set ELEVENLABS_API_KEY on the server.');
    return speechResponse('https://api.elevenlabs.io/v1/text-to-speech/' + encodeURIComponent(input.voice || elevenVoices[1].id),
      { text, model_id: input.model || 'eleven_multilingual_v2', voice_settings: { ...input.voiceSettings, speed } }, { 'xi-api-key': key }, signal);
  }
  const compatible = provider === 'kokoro' || provider === 'openai-compatible';
  const url = compatible ? endpoint(process.env.STUDIO_TTS_BASE_URL) : 'https://api.openai.com/v1';
  const key = compatible ? process.env.STUDIO_TTS_API_KEY : process.env.OPENAI_API_KEY;
  if (!url || (!compatible && !key)) throw new Error('Configure the speech endpoint and its API key on the server.');
  return speechResponse(url + '/audio/speech', {
    input: text, model: input.model || (compatible && process.env.STUDIO_TTS_MODEL) || (provider === 'kokoro' ? 'kokoro' : 'tts-1'),
    voice: input.voice || (provider === 'kokoro' ? kokoroVoices[0].id : 'alloy'), response_format: 'mp3', speed,
  }, bearer(key), signal);
}

// Legacy media callers still receive a single buffer.
export async function requestSpeech(input: SpeechInput & { provider: 'openai-tts' | 'elevenlabs' }) {
  const { response } = await remoteSpeech(input.provider, input);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length) throw new Error('The speech provider returned an empty file.');
  return bytes;
}

let localCheck: { executable: string; ready: boolean } | undefined;
function adapter(provider: SpeechProvider): SpeechAdapter | undefined {
  if (provider === 'espeak') {
    const executable = process.env.STUDIO_ESPEAK || 'espeak-ng';
    if (localCheck?.executable !== executable) {
      localCheck = { executable, ready: spawnSync(executable, ['--version'], { timeout: 1500 }).status === 0 };
    }
    if (!localCheck.ready) return;
    return { voices: localVoices, model: 'eSpeak NG', format: 'wav', synthesize: async (file, input) => {
      const language = languages[input.language || 'English'];
      if (!language) throw new Error('The selected language is not supported by eSpeak NG.');
      const limit = AbortSignal.timeout(90000);
      const signal = input.signal ? AbortSignal.any([input.signal, limit]) : limit;
      await runStudioProcess(executable, ['--stdin', '-v', language + '+' + input.voice,
        '-s', String(Math.round(165 * (input.speed ?? 1))), '-w', file], signal, { stdin: input.text });
    } };
  }

  const speechEndpoint = endpoint(process.env.STUDIO_TTS_BASE_URL);
  const piperEndpoint = endpoint(process.env.STUDIO_PIPER_BASE_URL);
  const details = {
    piper: piperEndpoint && { model: 'Piper', endpoint: piperEndpoint, format: 'wav' as const,
      voices: configuredVoices(process.env.STUDIO_PIPER_VOICES, piperVoices, true) },
    kokoro: speechEndpoint && { model: process.env.STUDIO_TTS_MODEL || 'kokoro', endpoint: speechEndpoint, format: 'mp3' as const,
      voices: configuredVoices(process.env.STUDIO_TTS_VOICES, kokoroVoices, true) },
    'openai-compatible': speechEndpoint && process.env.STUDIO_TTS_MODEL && { model: process.env.STUDIO_TTS_MODEL, endpoint: speechEndpoint,
      format: 'mp3' as const, voices: configuredVoices(process.env.STUDIO_TTS_VOICES, openAIVoices) },
    'openai-tts': process.env.OPENAI_API_KEY && { model: 'tts-1', endpoint: 'https://api.openai.com/v1', format: 'mp3' as const, voices: openAIVoices },
    elevenlabs: process.env.ELEVENLABS_API_KEY && { model: 'eleven_multilingual_v2', endpoint: 'https://api.elevenlabs.io/v1', format: 'mp3' as const, voices: elevenVoices },
  }[provider];
  if (!details || !details.voices.length) return;
  return { ...details, synthesize: async (file, input) => {
    const { response, signal } = await remoteSpeech(provider, input);
    try {
      await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), createWriteStream(file), { signal });
    } catch (error) {
      input.signal?.throwIfAborted();
      if (signal.aborted) throw new Error('Speech generation timed out. Retry or check the speech server.');
      throw error;
    }
  } };
}

export function isSpeechProvider(value: unknown): value is SpeechProvider {
  return speechProviderIds.some(provider => provider === value);
}

export function speechCapabilities(selected?: SpeechProvider) {
  const configured = selected || process.env.STUDIO_TTS_PROVIDER;
  const candidates = configured ? [configured] : ['piper', 'espeak', 'elevenlabs', 'openai-tts'];
  for (const provider of candidates) {
    if (!isSpeechProvider(provider)) continue;
    const service = adapter(provider);
    if (!service) continue;
    const { model, endpoint, voices, format } = service;
    const defaultVoice = voices.find(voice => voice.id === process.env.STUDIO_TTS_DEFAULT_VOICE)?.id || voices[0].id;
    return { provider, voices, format, defaultVoice, model, endpoint };
  }
  return null;
}

export async function checkPiperConnection(baseUrl: string): Promise<string> {
  try {
    const response = await fetch(baseUrl + '/health', { signal: AbortSignal.timeout(2500), redirect: 'error' });
    await response.body?.cancel();
    if (!response.ok) return `Piper health check returned HTTP ${response.status}. Check that STUDIO_PIPER_BASE_URL points to the Piper HTTP server.`;
    return '';
  } catch {
    return 'Cannot reach Piper. Start the Piper HTTP server and check STUDIO_PIPER_BASE_URL on the backend.';
  }
}

export async function writeSpeech(file: string, input: SpeechInput & { provider: SpeechProvider }) {
  const service = adapter(input.provider);
  if (!service) throw new Error('This speech provider is unavailable. Configure a provider in Settings → Text-to-speech.');
  const language = input.language || 'English';
  const voice = service.voices.find(voice => voice.id === input.voice && (!voice.language || voice.language === language));
  if (!voice) throw new Error('Choose a speech voice that supports the selected language.');
  await service.synthesize(file, input);
  if (!(await fs.stat(file)).size) throw new Error('The speech provider returned an empty file.');
}

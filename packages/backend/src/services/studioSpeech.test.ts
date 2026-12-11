import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { checkPiperConnection, speechCapabilities, writeSpeech } from './speechProviders.js';
import { concatMedia, mixNarration, renderSceneSpeech } from './studioAudio.js';
import { planNarration } from './studioPlanning.js';
import { renderingTools, validateStudioMedia } from './studioProcess.js';
import { mediaRequest } from './studioMediaTypes.js';

const chat = vi.hoisted(() => vi.fn());
vi.mock('./ai/index.js', () => ({ callChatCompletionStream: chat }));

let directory: string;
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'sourcepilot-speech-test-'));
  vi.stubEnv('STUDIO_TTS_PROVIDER', 'piper');
  vi.stubEnv('STUDIO_PIPER_BASE_URL', 'http://localhost:5098');
  vi.stubEnv('STUDIO_PIPER_VOICES', '');
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  await fs.rm(directory, { recursive: true, force: true });
});

function wave() {
  const samples = 22050;
  const data = Buffer.alloc(44 + samples * 2);
  data.write('RIFF'); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(samples, 24); data.writeUInt32LE(samples * 2, 28);
  data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write('data', 36);
  data.writeUInt32LE(samples * 2, 40);
  for (let n = 0; n < samples; n++) data.writeInt16LE(Math.round(5000 * Math.sin(n / 10)), 44 + n * 2);
  return new Response(new Uint8Array(data), { headers: { 'Content-Type': 'audio/wav' } });
}

it('lists server-approved voices and sends Piper the selected voice and inverse speed', async () => {
  const speech = speechCapabilities();
  expect(speech?.voices.map(voice => voice.id)).toEqual(['en_US-lessac-medium', 'en_US-ryan-medium']);
  const fetch = vi.fn().mockImplementation(wave);
  vi.stubGlobal('fetch', fetch);
  await writeSpeech(path.join(directory, 'voice.wav'), { provider: 'piper', voice: 'en_US-ryan-medium', speed: 1.25, text: 'Hello' });
  expect(fetch.mock.calls[0][0]).toBe('http://localhost:5098/synthesize');
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ text: 'Hello', voice: 'en_US-ryan-medium', length_scale: 0.8 });
  expect((await fs.readFile(path.join(directory, 'voice.wav'))).subarray(0, 4).toString()).toBe('RIFF');
});

it('streams OpenAI-compatible audio through the dedicated speech endpoint and hides rejected credentials', async () => {
  vi.stubEnv('STUDIO_TTS_BASE_URL', 'http://localhost:8880/v1');
  vi.stubEnv('STUDIO_TTS_MODEL', 'speech-model');
  vi.stubEnv('STUDIO_TTS_API_KEY', 'test-only');
  const fetch = vi.fn().mockResolvedValueOnce(new Response('test-only', { status: 401 })).mockImplementationOnce(wave);
  vi.stubGlobal('fetch', fetch);
  const file = path.join(directory, 'voice.mp3');
  const input = { provider: 'openai-compatible' as const, voice: 'nova', text: 'Hello' };
  await expect(writeSpeech(file, input)).rejects.toThrow('rejected its credentials');
  expect(fetch).toHaveBeenCalledTimes(1);
  await writeSpeech(file, input);
  expect(fetch.mock.calls[1][0]).toBe('http://localhost:8880/v1/audio/speech');
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({ model: 'speech-model', voice: 'nova' });
  vi.stubEnv('STUDIO_TTS_BASE_URL', 'http://user:secret@localhost/v1');
  expect(speechCapabilities('openai-compatible')).toBeNull();
});

it('retries transient HTTP errors and rejects an incompatible language before calling a provider', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 })).mockImplementationOnce(wave);
  vi.stubGlobal('fetch', fetch);
  const input = { provider: 'piper' as const, voice: 'en_US-ryan-medium', text: 'Hello' };
  await expect(writeSpeech(path.join(directory, 'broken.wav'), { ...input, language: 'Tamil' })).rejects.toThrow('selected language');
  expect(fetch).not.toHaveBeenCalled();
  await writeSpeech(path.join(directory, 'retry.wav'), input);
  expect(fetch).toHaveBeenCalledTimes(2);
  await expect(writeSpeech(path.join(directory, 'stop.wav'), { ...input, signal: AbortSignal.abort() })).rejects.toThrow();
});

it.each([1, 2])('generates a sourced script with %i speaker(s) and reports preparation progress', async speakers => {
  const request = mediaRequest.parse({ type: 'audio-overview', style: 'interview', duration: 30, speakers });
  if (request.type !== 'audio-overview') throw new Error('Expected audio request');
  const turns = [{ speaker: 0, text: 'A Service provides a stable endpoint.' }];
  if (speakers === 2) turns.push({ speaker: 1, text: 'Which pods receive the traffic?' });
  chat.mockImplementation(async function* () { yield JSON.stringify({ scenes: [{ title: 'Kubernetes Services', turns, references: [1] }] }); });
  const progress = vi.fn();
  const scenes = await planNarration(request, [{ name: 'lab.txt', sourceId: '1', text: 'A Service provides a stable endpoint.' }], new AbortController().signal, progress);
  expect(scenes[0].turns).toEqual(turns);
  expect(scenes[0].references).toEqual([1]);
  expect(progress).toHaveBeenCalledWith(expect.any(Number), 'Writing scene 1 of 1');
  expect(chat.mock.calls[0][0][1].content).toContain('lab.txt');
});

it.skipIf(!renderingTools().audio)('renders mock speech, keeps a pause between speakers, and exports playable MP3 and WAV', async () => {
  const request = mediaRequest.parse({ type: 'audio-overview', style: 'interview', duration: 30, speakers: 2, speakerPause: 0.65 });
  if (request.type !== 'audio-overview') throw new Error('Expected audio request');
  vi.stubGlobal('fetch', vi.fn().mockImplementation(wave));
  const speech = speechCapabilities();
  if (!speech) throw new Error('Expected a provider');
  const signal = new AbortController().signal;
  const result = await renderSceneSpeech({ title: 'Lab', visual: 'Lab', labels: ['Lab'], animation: 'flow', values: [], transition: 'wipe',
    duration: 3, turns: [{ speaker: 0, text: 'First' }, { speaker: 1, text: 'Second' }], references: [] },
  0, request, speech, directory, directory, signal);
  await concatMedia([result.file], 'concat.txt', 'joined.wav', directory, signal);
  for (const format of ['mp3', 'wav']) {
    const file = 'overview.' + format;
    await mixNarration('joined.wav', file, { music: true, normalize: true }, directory, signal);
    const media = await validateStudioMedia(path.join(directory, file), format as 'mp3' | 'wav', true, signal);
    expect(media.duration).toBeGreaterThan(2.4);
    expect(media.streams[0].codec_type).toBe('audio');
  }
});

it('reports an unreachable Piper server before rendering', async () => {
  const fetch = vi.fn().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(new Response(null));
  vi.stubGlobal('fetch', fetch);
  const endpoint = 'http://localhost:5098';
  await expect(checkPiperConnection(endpoint)).resolves.toContain('Start the Piper HTTP server');
  await expect(checkPiperConnection(endpoint)).resolves.toBe('');
  expect(fetch).toHaveBeenCalledWith(endpoint + '/health', expect.objectContaining({ redirect: 'error' }));
});

it.skipIf(!renderingTools().audio)('rejects audio in the wrong container and empty output', async () => {
  const valid = path.join(directory, 'wrong.mp3');
  await fs.writeFile(valid, new Uint8Array(await wave().arrayBuffer()));
  const signal = new AbortController().signal;
  await expect(validateStudioMedia(valid, 'mp3', true, signal)).rejects.toThrow('expected playable streams');
  const empty = path.join(directory, 'empty.mp3');
  await fs.writeFile(empty, '');
  await expect(validateStudioMedia(empty, 'mp3', true, signal)).rejects.toThrow();
});

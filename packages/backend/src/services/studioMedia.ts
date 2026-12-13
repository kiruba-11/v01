import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getPool } from '../db/init.js';
import { cancelJob, enqueueJob, updateJobProgress, type Job } from './jobQueue.js';
import { speechCapabilities, type SpeechProvider } from './speechProviders.js';
import { concatMedia, mediaDigest, mixNarration, renderSceneSpeech, videoMusicPath } from './studioAudio.js';
import { planNarration, planSlides, studioEvidence } from './studioPlanning.js';
import { planVideoStoryboard, selectVideoStyle } from './studioStoryboard.js';
import { estimateNarrationSeconds, prepareVideoNarration, savedLesson, videoNarrationDigest } from './studioVideoNarration.js';
import { validateStudioMedia, renderingTools, studioRoot } from './studioProcess.js';
import { exportSlides } from './studioSlides.js';
import { kokoroConfiguration, kokoroSpeakerVoices, kokoroVoiceOptions } from './studioKokoro.js';
import { defaultVideoTheme, listVideoThemes } from './studioVideoThemes.js';
import { renderVideo } from './studioVideo.js';
import { resolveVideoRequest, type Evidence, type MediaRequest, type Scene, type Slide, type StudioMedia } from './studioMediaTypes.js';

export const studioColumns = 'a.id, a.title, a.artifact_type AS type, a.status, a.created_at AS "createdAt", a.updated_at AS "updatedAt", a.content';
const activeRuns = new Map<string, AbortController>();

export const studioDirectory = (id: string) => path.join(studioRoot(), id);

export function studioMediaCapabilities(provider?: SpeechProvider) {
  const speech = speechCapabilities(provider), tools = renderingTools();
  const kokoro = kokoroConfiguration();
  const unavailable = provider || process.env.STUDIO_TTS_PROVIDER
    ? 'The selected speech provider is unavailable. Open Settings → Text-to-speech and check the server configuration.'
    : 'Set up local Piper or another speech provider in Settings → Text-to-speech.';
  return {
    provider: speech?.provider ?? null, voices: speech?.voices ?? [], defaultVoice: speech?.defaultVoice,
    audio: !!speech && tools.audio, video: !!kokoro && tools.video,
    silentVideo: tools.video, videoMusic: Boolean(videoMusicPath()), kokoroVoices: kokoroVoiceOptions(kokoro), defaultKokoroVoice: kokoro?.voice, characterDialogue: Boolean(kokoro && kokoroSpeakerVoices().length === 2), videoThemes: listVideoThemes(), defaultVideoTheme: defaultVideoTheme(),
    audioReason: !speech ? unavailable : !tools.audio ? 'Install FFmpeg with MP3 encoding and ffprobe on the server.' : '',
    videoReason: !kokoro ? 'Configure the Kokoro model, voices, voice and language on the server to narrate video.' : !tools.video ? 'Install FFmpeg with H.264 encoding and ffprobe on the server.' : '',
  };
}

export async function loadStudioArtifact(notebookId: string, owner: string, id: string) {
  return (await getPool().query<StudioMedia>(`SELECT ${studioColumns} FROM artifacts a JOIN notebooks n ON n.id = a.notebook_id
    WHERE a.id = $1 AND n.id = $2 AND n.owner_id = $3 AND n.deleted_at IS NULL AND a.deleted_at IS NULL AND a.content ? 'request'`,
  [id, notebookId, owner])).rows[0];
}

export async function enqueueStudioRun(artifact: StudioMedia, notebookId: string, userId: string) {
  const run = artifact.content.run;
  try {
    const queueId = await enqueueJob({
      action: 'studio_media', sourceId: artifact.id, notebookId, userId, url: run,
    }, -5, { idempotencyKey: 'studio-media:' + artifact.id + ':' + run, maxAttempts: 1 });
    await getPool().query(`UPDATE artifacts SET content = content || jsonb_build_object('queueId', $3::text)
      WHERE id = $1 AND content->>'run' = $2`, [artifact.id, run, queueId]);
    return queueId;
  } catch {
    await getPool().query(`UPDATE artifacts SET status = 'failed',
      content = content || '{"error":"Could not queue this Studio job. Check Redis and retry.","stage":"Queue unavailable"}'::jsonb
      WHERE id = $1 AND content->>'run' = $2 AND status = 'pending'`, [artifact.id, run]);
    throw new Error('Could not queue this Studio job. Check Redis and retry.');
  }
}

export async function cancelStudioRun(artifact: StudioMedia) {
  activeRuns.get(artifact.content.run)?.abort();
  if (artifact.content.queueId) await cancelJob(artifact.content.queueId).catch(() => {});
}

function mergeSources(existing: StudioMedia['content']['sources'], evidence: Evidence[]) {
  const sources = [...(existing ?? [])];
  const mapping = evidence.map(passage => {
    const found = sources.findIndex(source => source.id === passage.sourceId);
    if (found >= 0) return found + 1;
    sources.push({ id: passage.sourceId, name: passage.name });
    return sources.length;
  });
  return { sources, map: (refs: number[]) => [...new Set(refs.map(ref => mapping[ref - 1]).filter(Boolean))], mapping };
}

export async function processStudioJob(job: Job): Promise<boolean | undefined> {
  const client = await getPool().connect();
  try {
    const { rows: [row] } = await client.query<{ acquired: boolean }>(
      'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired',
      ['studio-render:' + String(job.data.sourceId)],
    );
    if (!row.acquired) return;
    return await renderStudioJob(job);
  } finally {
    // Closing this session releases the lock even if the worker could not write a terminal state.
    client.release(true);
  }
}

async function renderStudioJob(job: Job): Promise<boolean> {
  const { sourceId: id, notebookId, userId, url: run } = job.data;
  const pool = getPool();
  const row = await loadStudioArtifact(notebookId, userId, id);
  if (!row || row.content.run !== run) return false;
  if (row.status === 'completed' || row.status === 'draft') return true;
  if (row.status !== 'pending' && row.status !== 'processing') return false;
  const request = row.content.request;
  const abort = new AbortController();
  const { signal } = abort;
  activeRuns.set(run, abort);
  let polling = false;
  let currentStage = 'Starting Studio job';
  const watch = setInterval(async () => {
    if (polling) return;
    polling = true;
    try {
      const current = await loadStudioArtifact(notebookId, userId, id);
      if (!current || current.content.run !== run || current.status === 'cancelled') abort.abort();
    } catch { /* A temporary database failure does not cancel a renderer. */ }
    finally { polling = false; }
  }, 1800);
  watch.unref();
  const root = studioDirectory(id);
  const cache = path.join(root, 'cache');
  let temporary: string | undefined;
  let published: string | undefined;

  async function progress(percent: number, stage: string) {
    signal.throwIfAborted();
    currentStage = stage;
    const updated = await pool.query(`UPDATE artifacts SET status = 'processing', updated_at = NOW(),
      content = content || jsonb_build_object('progress', $3::int, 'stage', $4::text)
      WHERE id = $1 AND content->>'run' = $2 AND status IN ('pending','processing') AND deleted_at IS NULL`,
    [id, run, percent, stage]);
    if (!updated.rowCount) abort.abort();
    signal.throwIfAborted();
    await updateJobProgress(job.id, percent, stage).catch(() => {});
  }

  async function saveDraft(parts: { slides?: Slide[]; scenes?: Scene[]; sources: StudioMedia['content']['sources']; styleChoice?: StudioMedia['content']['styleChoice']; narrationDigest?: string }) {
    await pool.query(`UPDATE artifacts SET content = content || $3::jsonb, updated_at = NOW()
      WHERE id = $1 AND content->>'run' = $2 AND status = 'processing' AND deleted_at IS NULL`, [id, run, JSON.stringify(parts)]);
  }

  async function readEvidence(): Promise<Evidence[]> {
    const client = await pool.connect();
    try { return await studioEvidence(client, notebookId, request); } finally { client.release(); }
  }

  async function finish(status: 'draft' | 'completed', result: Record<string, unknown>) {
    signal.throwIfAborted();
    const finished = await pool.query(`UPDATE artifacts SET status = $3, content = content || $4::jsonb, updated_at = NOW()
      WHERE id = $1 AND content->>'run' = $2 AND status = 'processing' AND deleted_at IS NULL`,
    [id, run, status, JSON.stringify({ ...result, progress: status === 'completed' ? 100 : 45, stage: status === 'draft' ? 'Storyboard ready for review' : 'Files ready', error: null })]);
    return Boolean(finished.rowCount);
  }

  try {
    let { slides, scenes, sources, styleChoice, narrationDigest } = row.content;
    if (row.content.task !== 'render') {
      await progress(6, 'Preparing script from notebook sources');
      const evidence = await readEvidence();
      const index = row.content.index ?? undefined;
      const previouslyVerified = request.type === 'video-overview' && scenes && narrationDigest === videoNarrationDigest(scenes, request);
      const refs = mergeSources(index === undefined ? [] : sources, evidence);
      sources = refs.sources;
      if (request.type === 'video-overview' && request.style === 'auto' && index === undefined) {
        await progress(8, 'Choosing a visual style from notebook sources');
        styleChoice = await selectVideoStyle(request, evidence, signal);
      }
      if (request.type === 'slide-deck') {
        const generated = (await planSlides(request, evidence, signal, progress, index, slides)).map(slide => ({
          ...slide, references: refs.map(slide.references),
          chart: slide.chart.map(point => ({ ...point, source: refs.mapping[point.source - 1] })),
        }));
        slides = index === undefined ? generated : slides?.map((slide, n) => n === index ? generated[0] : slide);
      } else {
        const planned = request.type === 'video-overview'
          ? await planVideoStoryboard(resolveVideoRequest(request, styleChoice?.style), evidence, signal, progress, index, scenes, run)
          : await planNarration(request, evidence, signal, progress, index, scenes);
        const generated = planned.map(scene => ({ ...scene, references: refs.map(scene.references) }));
        scenes = index === undefined ? generated : scenes?.map((scene, n) => n === index
          ? { ...generated[0], references: [...new Set([...scene.references, ...generated[0].references])].slice(0, 8), asset: scene.asset } : scene);
        if (request.type === 'video-overview' && request.narrationEnabled !== false && scenes && (index === undefined || previouslyVerified)) {
          narrationDigest = videoNarrationDigest(scenes, request);
        }
      }
      await saveDraft({ slides, scenes, sources, styleChoice, narrationDigest });
      if (request.type === 'audio-overview' && request.autoTitle && scenes?.[0]) {
        await pool.query(`UPDATE artifacts SET title=$3 WHERE id=$1 AND content->>'run'=$2 AND status='processing'`,
          [id, run, scenes[0].title]);
      }
      if (request.type === 'video-overview' && (request.reviewStoryboard !== false || row.content.task === 'scene')) return await finish('draft', {});
    }
    if (request.type === 'video-overview' && request.narrationEnabled !== false && scenes &&
        narrationDigest !== videoNarrationDigest(scenes, request)) {
      await progress(20, 'Checking the voiceover before recording');
      const evidence = await readEvidence();
      const links = mergeSources(sources, evidence);
      const lessons = scenes.map((scene, index) => savedLesson(scene, request, index));
      const checked = await prepareVideoNarration(lessons, evidence, request, signal,
        scenes.map((scene, index) => ({ number: index + 1, turns: scene.turns, references: [] })));
      scenes = scenes.map((scene, index) => ({
        ...scene,
        turns: checked[index].turns,
        references: [...new Set([...scene.references, ...links.map(checked[index].references)])].slice(0, 8),
        lesson: { ...lessons[index].lesson, estimatedNarrationSeconds: estimateNarrationSeconds(checked[index].turns, request.speed) },
      }));
      narrationDigest = videoNarrationDigest(scenes, request);
      await saveDraft({ scenes, sources: links.sources, narrationDigest });
    }
    await fs.mkdir(cache, { recursive: true });
    temporary = await fs.mkdtemp(path.join(root, '.work-'));
    const dir = temporary;
    let formats: string[], duration: number | undefined;
    if (request.type === 'slide-deck') {
      if (!slides?.length) throw new Error('Generate slides before exporting.');
      await progress(65, 'Exporting PowerPoint and PDF');
      await exportSlides(slides, request, sources ?? [], dir, signal);
      const pptx = await fs.open(path.join(dir, 'deck.pptx'));
      try {
        const magic = Buffer.alloc(2);
        await pptx.read(magic, 0, 2, 0);
        if (magic.toString() !== 'PK') throw new Error('The PowerPoint export failed validation.');
      } finally { await pptx.close(); }
      const pdf = await fs.open(path.join(dir, 'deck.pdf'));
      try {
        const magic = Buffer.alloc(5);
        await pdf.read(magic, 0, 5, 0);
        if (magic.toString() !== '%PDF-') throw new Error('The PDF export failed validation.');
      } finally { await pdf.close(); }
      formats = ['pptx', 'pdf'];
    } else {
      const silent = request.type === 'video-overview' && request.narrationEnabled === false;
      const provider = request.type === 'audio-overview' ? speechCapabilities(request.speechProvider) : null;
      if (!scenes?.length) throw new Error('Generate a storyboard or narration before rendering.');
      if (request.type === 'video-overview') {
        await renderVideo(scenes, resolveVideoRequest(request, styleChoice?.style), !silent, dir, cache, path.join(root, 'assets'), signal, progress, sources);
        formats = ['mp4'];
      } else if (provider) {
        const timeline: string[] = [];
        for (const [index, scene] of scenes.entries()) {
          await progress(50 + Math.round(index / scenes.length * 40), `Synthesizing narration section ${index + 1} of ${scenes.length}`);
          const voice = await renderSceneSpeech(scene, index, request, provider, dir, cache, signal);
          timeline.push(voice.file);
        }
        await progress(91, 'Processing audio and exporting ' + request.format.toUpperCase());
        await concatMedia(timeline, 'speech.txt', 'narration.wav', dir, signal);
        await mixNarration('narration.wav', 'overview.' + request.format, { music: request.music, normalize: true }, dir, signal);
        formats = [request.format];
      } else throw new Error('Configure a speech provider to generate an audio overview.');
      await progress(97, 'Finalizing and verifying media');
      const format = request.type === 'video-overview' ? 'mp4' : request.format;
      const audioRequired = !silent || request.music || (request.type === 'video-overview' && request.effects && (scenes.length > 1 || request.references && scenes.some(scene => scene.references.length)));
      const media = await validateStudioMedia(path.join(dir, 'overview.' + format), format, Boolean(audioRequired), signal);
      duration = media.duration;
    }
    await progress(99, 'Saving validated Studio output');
    const fileRoot = path.join(root, 'files');
    const outputId = randomUUID();
    const files = path.join(fileRoot, outputId);
    const ready = path.join(dir, 'ready');
    await fs.mkdir(fileRoot, { recursive: true });
    await fs.mkdir(ready);
    for (const extension of formats) {
      const filename = (request.type === 'slide-deck' ? 'deck.' : 'overview.') + extension;
      await fs.rename(path.join(dir, filename), path.join(ready, filename));
    }
    signal.throwIfAborted();
    await fs.rename(ready, files);
    published = files;
    const ok = await finish('completed', { output: { run: outputId, formats, duration } });
    if (ok) published = undefined;
    if (ok && row.content.output) {
      await fs.rm(path.join(root, 'files', row.content.output.run), { recursive: true, force: true }).catch(() => {});
    }
    return ok;
  } catch (error) {
    if (signal.aborted) return false;
    const raw = error instanceof Error ? error.message : 'Media rendering failed.';
    const message = /ENOSPC|No space left on device/i.test(raw) ? 'Studio storage is full. Free space on the server and retry.' : raw;
    await pool.query(`UPDATE artifacts SET status = 'failed', updated_at = NOW(),
      content = content || jsonb_build_object('error', $3::text, 'stage', $4::text)
      WHERE id = $1 AND content->>'run' = $2 AND status IN ('pending','processing')`, [id, run, message.slice(0, 350), 'Failed during: ' + currentStage]);
    throw error;
  } finally {
    clearInterval(watch);
    activeRuns.delete(run);
    if (published) await fs.rm(published, { recursive: true, force: true }).catch(() => {});
    if (temporary) await fs.rm(temporary, { recursive: true, force: true }).catch(() => {});
  }
}

export function newMediaContent(request: MediaRequest): StudioMedia['content'] {
  const planned = request.type === 'video-overview' && request.seed === undefined ? { ...request, seed: newVideoSeed() } : request;
  const identity = request.type === 'video-overview'
    ? { ...request, seed: undefined, audience: request.audience === 'general' ? undefined : request.audience }
    : request;
  return { request: planned, digest: mediaDigest(identity), run: randomUUID(), task: 'generate', stage: 'Queued', progress: 0 };
}

export const newVideoSeed = () => randomBytes(4).readUInt32BE();

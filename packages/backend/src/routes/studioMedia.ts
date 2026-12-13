import { defaultVideoTheme, loadVideoTheme } from '../services/studioVideoThemes.js';
import { Router, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import jwt from 'jsonwebtoken';
import multer from 'multer';
import { z } from 'zod';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { authenticateToken } from '../middleware/auth.js';
import { getPool } from '../db/init.js';
import { getJwtSecret } from '../utils/jwtSecret.js';
import { validateAIConfig } from '../services/ai/config.js';
import { cancelStudioRun, enqueueStudioRun, loadStudioArtifact, newMediaContent, newVideoSeed, studioColumns, studioDirectory, studioMediaCapabilities } from '../services/studioMedia.js';
import { mediaRequest, resolveVideoRequest, sceneSchema, slideSchema, videoStyle, type MediaRequest, type StudioMedia } from '../services/studioMediaTypes.js';
import { previewVideoScene } from '../services/studioVideo.js';
import { checkPiperConnection, isSpeechProvider, speechCapabilities, writeSpeech } from '../services/speechProviders.js';
import { studioBriefSchema, hasStudioBrief } from '../services/studioCreativeBrief.js';
import { directStudioCreation, resolveCreativeMedia, StudioClarification, StudioPreviewExpired } from '../services/studioCreativeDirector.js';
import { studioEvidence } from '../services/studioPlanning.js';
import { mediaDigest } from '../services/studioAudio.js';

const router = Router({ mergeParams: true });
const uuid = z.string().uuid();
const formats = { mp3: 'audio/mpeg', wav: 'audio/wav', mp4: 'video/mp4', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', pdf: 'application/pdf' };
const fileSecret = () => getJwtSecret() + ':studio-file';
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024, files: 1 } });
const toolNames = { 'audio-overview': 'Audio overview', 'slide-deck': 'Slide deck', 'video-overview': 'Video overview' };
type Handler = (req: Request, res: Response) => Promise<void>;

function route(handler: Handler) {
  return (req: Request, res: Response, next: (error: unknown) => void) => { void handler(req, res).catch(next); };
}

function owner(req: Request): string {
  return (req as Request & { userId: string }).userId;
}

function publicArtifact(item: StudioMedia) {
  const { request, stage, progress, error, slides, scenes, sources, output, styleChoice } = item.content;
  return { id: item.id, title: item.title, type: item.type, status: item.status, createdAt: item.createdAt, updatedAt: item.updatedAt,
    request, stage, progress, error, slides, scenes, sources, output, styleChoice };
}

async function find(req: Request, res: Response) {
  const { notebookId, id } = req.params;
  const artifact = uuid.safeParse(id).success && uuid.safeParse(notebookId).success
    ? await loadStudioArtifact(notebookId, owner(req), id) : undefined;
  if (!artifact) res.status(404).json({ error: 'Studio media was not found.' });
  return artifact;
}

async function checkAvailability(request: MediaRequest, task: StudioMedia['content']['task']) {
  if (task !== 'render' && !validateAIConfig('chat').valid) return 'Configure a chat provider to plan Studio content.';
  if (request.type === 'slide-deck') return '';
  if (request.type === 'video-overview') {
    try { loadVideoTheme(request.theme ?? defaultVideoTheme()); }
    catch (error) { return error instanceof Error ? error.message : 'Could not load the video theme.'; }
  }
  const tools = studioMediaCapabilities(request.speechProvider);
  if (request.type === 'video-overview' && request.narrationEnabled === false) {
    return tools.silentVideo ? '' : 'Install FFmpeg with H.264 and AAC support and ffprobe on the server.';
  }
  if (request.type === 'audio-overview' && !tools.audio) return tools.audioReason;
  if (request.type === 'video-overview') return tools.videoReason;
  const available = tools.voices.filter(voice => !voice.language || voice.language === request.language);
  if (available.length < request.speakers) return 'This speech provider has too few voices for the selected language and speaker count. Change the voice provider or language in Studio Settings.';
  if (request.voices.length > request.speakers || new Set(request.voices).size !== request.voices.length ||
      request.voices.some(voice => !available.some(item => item.id === voice))) {
    return 'Choose a distinct supported voice for each speaker in the selected language.';
  }
  const speech = speechCapabilities(request.speechProvider);
  if (speech?.provider === 'piper' && speech.endpoint) return checkPiperConnection(speech.endpoint);
  return '';
}

// A scoped, expiring ticket allows the native player to make byte-range requests without an Authorization header.
router.get('/:id/file/:format', route(async (req, res) => {
  const { id, notebookId, format } = req.params;
  if (!uuid.safeParse(id).success || !uuid.safeParse(notebookId).success || !Object.prototype.hasOwnProperty.call(formats, format)) {
    res.sendStatus(404); return;
  }
  let claims: jwt.JwtPayload;
  try {
    const ticket = typeof req.query.ticket === 'string' ? req.query.ticket : '';
    claims = jwt.verify(ticket, fileSecret(), { audience: 'sourcepilot-studio-file', algorithms: ['HS256'] }) as jwt.JwtPayload;
  } catch { res.sendStatus(401); return; }
  if (claims.artifact !== id || claims.notebook !== notebookId || typeof claims.sub !== 'string') { res.sendStatus(403); return; }
  const artifact = await loadStudioArtifact(notebookId, claims.sub, id);
  const output = artifact?.content.output;
  if (!output || output.run !== claims.run || !uuid.safeParse(output.run).success || !output.formats.includes(format)) {
    res.sendStatus(404); return;
  }
  const filename = (artifact.type === 'slide-deck' ? 'deck.' : 'overview.') + format;
  res.set('Cache-Control', 'private, no-store');
  res.type(formats[format as keyof typeof formats]);
  if (req.query.download === '1') res.attachment(filename);
  res.sendFile(filename, { root: path.join(studioDirectory(id), 'files', output.run) }, error => {
    if (error && !res.headersSent) res.sendStatus(404);
  });
}));

router.use(authenticateToken);

router.get('/', route(async (req, res) => {
  if (!uuid.safeParse(req.params.notebookId).success) { res.sendStatus(404); return; }
  const { rows } = await getPool().query<StudioMedia>(`SELECT ${studioColumns} FROM artifacts a JOIN notebooks n ON n.id = a.notebook_id
    WHERE n.id = $1 AND n.owner_id = $2 AND n.deleted_at IS NULL AND a.deleted_at IS NULL AND a.content ? 'request'
    ORDER BY a.created_at DESC`, [req.params.notebookId, owner(req)]);
  res.json(rows.map(publicArtifact));
}));

const creativeInput = z.object({
  brief: studioBriefSchema.optional(), planToken: z.string().max(20000).optional(), revision: z.string().max(1700).optional(),
});

function createOrPreview(preview: boolean) {
  return route(async (req, res) => {
    const parsed = mediaRequest.safeParse({ ...req.body, creative: undefined });
    const extra = creativeInput.safeParse(req.body);
    if (!parsed.success || !extra.success || !uuid.safeParse(req.params.notebookId).success) {
      res.status(400).json({ error: 'Check the duration, slide count, and the other Studio settings.' }); return;
    }
    let request: MediaRequest = { ...parsed.data, sourceIds: [...new Set(parsed.data.sourceIds)].sort() };
    const userId = owner(req), { notebookId } = req.params;
    if (preview || extra.data.planToken || hasStudioBrief(extra.data.brief)) {
      const pool = getPool();
      const notebook = await pool.query('SELECT 1 FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL', [notebookId, userId]);
      if (!notebook.rowCount) { res.sendStatus(404); return; }
      const client = await pool.connect();
      const controller = new AbortController();
      res.once('close', () => controller.abort());
      try {
        const evidence = await studioEvidence(client, notebookId, request).catch(error => {
          if (error instanceof Error && error.message === 'Add a ready source before generating media.') return [];
          throw error;
        }).finally(() => client.release());
        if (!evidence.length) { res.status(422).json({ error: 'Add a ready notebook source first.' }); return; }
        const result = await directStudioCreation({ userId, notebookId, tool: request.type, settings: request, evidence,
          brief: extra.data.brief, preview, token: preview ? undefined : extra.data.planToken, revision: extra.data.revision, signal: controller.signal });
        if (result) {
          request = { ...resolveCreativeMedia(request, result.creative.plan.options), creative: result.creative,
            topic: request.topic || result.creative.plan.topic };
          if (preview) {
            const { duration, speakers, narrationEnabled, speed, music } = request.type === 'slide-deck'
              ? { duration: undefined, speakers: undefined, narrationEnabled: undefined, speed: undefined, music: undefined }
              : { ...request, narrationEnabled: request.type === 'audio-overview' || request.narrationEnabled !== false };
            res.json({ plan: result.creative.plan, token: result.token, settings: { style: request.style, duration, speakers, narrationEnabled, speed, music,
              count: request.type === 'slide-deck' ? request.count : request.type === 'video-overview' ? request.sceneCount : undefined,
              aspect: request.type === 'audio-overview' ? undefined : request.aspect } });
            return;
          }
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof StudioClarification) { res.status(preview ? 200 : 409).json(error.details); return; }
        if (error instanceof StudioPreviewExpired) { res.status(409).json({ error: error.message }); return; }
        res.status(502).json({ error: 'Studio could not plan this creation. Check your AI provider settings and try again.' }); return;
      }
    }
    if (request.type === 'video-overview' && request.sceneCount && request.sceneCount * 3 > request.duration) {
      res.status(400).json({ error: 'Allow at least three seconds for each scene.' }); return;
    }
    if (request.type === 'audio-overview' && !request.speechProvider) {
      request.speechProvider = speechCapabilities()?.provider;
    }
    const unavailable = await checkAvailability(request, 'generate');
    if (unavailable) { res.status(503).json({ error: unavailable }); return; }
    const content = newMediaContent(request);
    const client = await getPool().connect();
    let artifact: StudioMedia;
    try {
      await client.query('BEGIN');
      const notebook = await client.query('SELECT name FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL', [notebookId, userId]);
      if (!notebook.rowCount) { await client.query('ROLLBACK'); res.sendStatus(404); return; }
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['studio-media:' + notebookId + ':' + content.digest]);
      const seed = request.type === 'video-overview' && request.seed !== undefined ? String(request.seed) : null;
      const duplicate = await client.query<StudioMedia>(`SELECT ${studioColumns} FROM artifacts a
        WHERE notebook_id = $1 AND deleted_at IS NULL AND content->>'digest' = $2
        AND (($3::text IS NULL AND status IN ('pending','processing'))
          OR (content->'request'->>'seed' = $3 AND status IN ('pending','processing','draft','completed')))
        ORDER BY created_at DESC LIMIT 1`, [notebookId, content.digest, seed]);
      if (duplicate.rowCount) {
        await client.query('COMMIT'); res.status(202).json(publicArtifact(duplicate.rows[0])); return;
      }
      const ready = await client.query(`SELECT 1 FROM source_chunks sc JOIN sources s ON s.id = sc.source_id
        WHERE s.notebook_id = $1 AND s.extraction_status = 'completed' AND s.deleted_at IS NULL AND sc.deleted_at IS NULL
        AND (cardinality($2::uuid[]) = 0 OR s.id = ANY($2::uuid[])) LIMIT 1`, [notebookId, request.sourceIds]);
      if (!ready.rowCount) { await client.query('ROLLBACK'); res.status(422).json({ error: 'Add a ready notebook source first.' }); return; }
      const result = await client.query<StudioMedia>(`INSERT INTO artifacts AS a (notebook_id, user_id, artifact_type, title, content, status, source_ids)
        VALUES ($1,$2,$3,$4,$5,'pending',$6) RETURNING ${studioColumns}`, [
        notebookId, userId, request.type, (request.topic || notebook.rows[0].name || toolNames[request.type]).slice(0, 255),
        JSON.stringify(content), request.sourceIds,
      ]);
      artifact = result.rows[0];
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
    try {
      await enqueueStudioRun(artifact, notebookId, userId);
      res.status(202).json(publicArtifact(artifact));
    } catch (error) { res.status(503).json({ error: (error as Error).message }); }
  });
}

router.post('/plan', createOrPreview(true));
router.post('/', createOrPreview(false));

router.get('/:id', route(async (req, res) => {
  const found = await find(req, res);
  if (found) res.json(publicArtifact(found));
}));

router.get('/:id/scene-preview/:index', route(async (req, res) => {
  const item = await find(req, res);
  if (!item) return;
  const { request, scenes } = item.content;
  const index = Number(req.params.index);
  const scene = Number.isInteger(index) && scenes?.[index];
  if (request.type !== 'video-overview' || !scene) { res.sendStatus(404); return; }
  if (request.style === 'auto' && !item.content.styleChoice) { res.sendStatus(409); return; }
  const rendered = await previewVideoScene(scene, resolveVideoRequest(request, item.content.styleChoice?.style), index, path.join(studioDirectory(item.id), 'assets'));
  res.set('Cache-Control', 'private, no-store').type('image/png').send(rendered);
}));

const edits = z.object({
  slides: z.array(slideSchema).min(1).max(30).optional(),
  scenes: z.array(sceneSchema).min(1).max(40).optional(),
  style: videoStyle.optional(),
  title: z.string().trim().min(1).max(255).optional(),
});

router.patch('/:id', route(async (req, res) => {
  const item = await find(req, res);
  if (!item) return;
  const parsed = edits.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Check the edited content.' }); return; }
  const { slides, scenes, style, title } = parsed.data, request = { ...item.content.request };
  if ((slides && request.type !== 'slide-deck') || ((scenes || style) && request.type !== 'video-overview') ||
      scenes?.some(scene => scene.turns.some(turn => request.type === 'video-overview' && turn.speaker >= request.speakers))) {
    res.status(400).json({ error: 'Those settings do not match this media tool.' }); return;
  }
  if (scenes) {
    const total = scenes.reduce((sum, scene) => sum + scene.duration, 0);
    if (total < 15 || total > 600) { res.status(400).json({ error: 'Edited video must be between 15 seconds and 10 minutes.' }); return; }
    for (const scene of scenes) if (scene.asset) {
      try { await fs.access(path.join(studioDirectory(item.id), 'assets', scene.asset + '.png')); }
      catch { res.status(400).json({ error: 'A scene references a missing visual asset.' }); return; }
    }
    if (request.type === 'video-overview') request.duration = total;
  }
  if (slides && request.type === 'slide-deck') request.count = slides.length;
  if (style && request.type === 'video-overview') request.style = style;
  const draft = !!(slides || scenes || style);
  const saved = await getPool().query<StudioMedia>(`UPDATE artifacts AS a SET title = COALESCE($2,title), updated_at = NOW(),
    status = CASE WHEN $4 THEN 'draft' ELSE status END, content = content || $3::jsonb
    WHERE id = $1 AND deleted_at IS NULL AND status NOT IN ('pending','processing') RETURNING ${studioColumns}`,
  [item.id, title ?? null, JSON.stringify({ request, slides, scenes, ...(draft ? { stage: 'Edits saved', error: null } : {}) }), draft]);
  if (!saved.rowCount) { res.status(409).json({ error: 'Wait for the current job to finish.' }); return; }
  res.json(publicArtifact(saved.rows[0]));
}));

router.post('/:id/run', route(async (req, res) => {
  const item = await find(req, res);
  if (!item) return;
  const requested = z.object({ task: z.enum(['generate', 'render', 'slide', 'scene', 'retry']), index: z.number().int().min(0).optional() }).safeParse(req.body);
  if (!requested.success) { res.status(400).json({ error: 'Choose a supported generation action.' }); return; }
  const task = requested.data.task === 'retry' ? item.content.task : requested.data.task;
  const index = requested.data.task === 'retry' ? item.content.index : requested.data.index;
  const { slides, scenes, request } = item.content;
  if ((task === 'slide' && (request.type !== 'slide-deck' || index === undefined || !slides?.[index])) ||
      (task === 'scene' && (request.type !== 'video-overview' || index === undefined || !scenes?.[index])) ||
      (task === 'render' && (request.type === 'slide-deck' ? !slides?.length : !scenes?.length))) {
    res.status(400).json({ error: 'Save or generate a draft before running this action.' }); return;
  }
  const unavailable = await checkAvailability(request, task);
  if (unavailable) { res.status(503).json({ error: unavailable }); return; }
  const variation = request.type === 'video-overview' && requested.data.task === 'generate';
  const next = { run: randomUUID(), queueId: null, task, index: index ?? null, stage: 'Queued', progress: 0, error: null,
    ...(variation ? { request: { ...request, seed: newVideoSeed() } } : {}) };
  const updated = await getPool().query<StudioMedia>(`UPDATE artifacts AS a SET status='pending', updated_at=NOW(), content=content || $2::jsonb
    WHERE id = $1 AND deleted_at IS NULL AND status NOT IN ('pending','processing') RETURNING ${studioColumns}`, [item.id, JSON.stringify(next)]);
  if (!updated.rowCount) { res.status(409).json({ error: 'This Studio job is already running.' }); return; }
  try {
    await enqueueStudioRun(updated.rows[0], req.params.notebookId, owner(req));
    res.status(202).json(publicArtifact(updated.rows[0]));
  } catch (error) { res.status(503).json({ error: (error as Error).message }); }
}));

router.post('/:id/cancel', route(async (req, res) => {
  const item = await find(req, res);
  if (!item) return;
  const updated = await getPool().query<StudioMedia>(`UPDATE artifacts AS a SET status='cancelled', updated_at=NOW(),
    content=content || '{"stage":"Cancelled"}'::jsonb
    WHERE id = $1 AND status IN ('pending','processing') RETURNING ${studioColumns}`, [item.id]);
  if (!updated.rowCount) { res.status(409).json({ error: 'This job is no longer running.' }); return; }
  await cancelStudioRun(updated.rows[0]);
  res.json(publicArtifact(updated.rows[0]));
}));

router.delete('/:id', route(async (req, res) => {
  const item = await find(req, res);
  if (!item) return;
  const updated = await getPool().query(`UPDATE artifacts SET deleted_at=NOW(), updated_at=NOW() WHERE id=$1
    AND status NOT IN ('pending','processing') AND deleted_at IS NULL`, [item.id]);
  if (!updated.rowCount) { res.status(409).json({ error: 'Cancel the job before deleting the output.' }); return; }
  await fs.rm(studioDirectory(item.id), { force: true, recursive: true }).catch(() => {});
  res.sendStatus(204);
}));

router.get('/:id/ticket', route(async (req, res) => {
  const item = await find(req, res);
  if (!item) return;
  if (!item.content.output) { res.status(404).json({ error: 'The generation job has no completed file.' }); return; }
  const ticket = jwt.sign({ artifact: item.id, notebook: req.params.notebookId, run: item.content.output.run }, fileSecret(), {
    audience: 'sourcepilot-studio-file', subject: owner(req), expiresIn: '2h', algorithm: 'HS256',
  });
  res.set('Cache-Control', 'no-store').json({ ticket });
}));

router.post('/:id/assets', upload.single('image'), route(async (req, res) => {
  const item = await find(req, res);
  if (!item) return;
  if (item.type !== 'video-overview' || !req.file || !['image/png', 'image/jpeg', 'image/webp'].includes(req.file.mimetype)) {
    res.status(400).json({ error: 'Choose a PNG, JPEG or WebP visual asset under 4 MB.' }); return;
  }
  try {
    const image = await loadImage(req.file.buffer);
    if (image.width * image.height > 16_000_000) { res.status(400).json({ error: 'The image is too large.' }); return; }
    const size = Math.min(1, 1920 / Math.max(image.width, image.height));
    const canvas = createCanvas(Math.max(1, Math.round(image.width * size)), Math.max(1, Math.round(image.height * size)));
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    const dir = path.join(studioDirectory(item.id), 'assets');
    const id = randomUUID();
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, id + '.png'), await canvas.encode('png'));
    res.status(201).json({ id });
  } catch { res.status(400).json({ error: 'Could not decode the selected image.' }); }
}));

router.post('/voice-preview', route(async (req, res) => {
  if (req.body.provider !== undefined && !isSpeechProvider(req.body.provider)) {
    res.status(400).json({ error: 'Choose a configured speech provider.' }); return;
  }
  const speech = speechCapabilities(req.body.provider);
  const language = z.string().trim().min(1).max(50).safeParse(req.body.language);
  if (!speech || !language.success || !speech.voices.some(voice => voice.id === req.body.voice && (!voice.language || voice.language === language.data))) {
    res.status(400).json({ error: 'Choose an available Studio voice.' }); return;
  }
  const voice = req.body.voice as string;
  // The preview is fixed text and is generated only once per provider, language and voice.
  const cache = path.join(studioDirectory('voice-previews'), speech.provider);
  const key = mediaDigest([speech.model, speech.endpoint, language.data, voice]);
  const extension = speech.format;
  const file = path.join(cache, key + '.' + extension);
  try { await fs.access(file); } catch {
    const work = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-voice-'));
    try {
      const preview = path.join(work, 'voice.' + extension);
      const samples: Record<string, string> = {
        English: 'Welcome to SourcePilot. This is a preview of your narration voice.',
        Hindi: 'सोर्सपायलट में आपका स्वागत है। यह आपकी वर्णन आवाज़ का नमूना है।',
        Tamil: 'சோர்ஸ்பைலட்டுக்கு வரவேற்கிறோம். இது உங்கள் குரலின் மாதிரி.',
      };
      await writeSpeech(preview, { provider: speech.provider, voice, text: samples[language.data] || 'SourcePilot',
        language: language.data, speed: 1, signal: AbortSignal.timeout(30000) });
      await fs.mkdir(cache, { recursive: true });
      await fs.copyFile(preview, file);
    } finally { await fs.rm(work, { recursive: true, force: true }); }
  }
  res.type(extension === 'wav' ? 'audio/wav' : 'audio/mpeg').sendFile(file);
}));

export default router;

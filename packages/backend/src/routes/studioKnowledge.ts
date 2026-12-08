import { randomUUID } from 'node:crypto';
import { Router, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import type { StudioArtifact } from '../../../shared/studioReports.js';
import { getPool } from '../db/init.js';
import { authenticateToken } from '../middleware/auth.js';
import { createLogger } from '../utils/logger.js';
import { studioEvidence } from '../services/studioPlanning.js';
import {
  expandMap, generateMap, generateReport, mapMarkdown, MAX_MAP_NODES, referenceList, reportMarkdown, reportSettings,
} from '../services/studioKnowledge.js';

const router = Router({ mergeParams: true });
const logger = createLogger('studio-knowledge');
const uuid = z.string().uuid();
const version = z.object({ id: uuid, version: uuid });
const base = z.object({
  language: z.string().trim().min(1).max(50),
  sourceIds: z.array(uuid).max(100),
  replace: version.optional(),
  requestId: uuid,
});
const input = z.discriminatedUnion('type', [
  base.extend({ type: z.literal('mind-map'), topic: z.string().trim().max(500) }),
  base.extend({ type: z.literal('reports'), settings: reportSettings }),
  version.extend({ type: z.literal('expand'), target: z.number().int().min(0).max(MAX_MAP_NODES - 1) }),
]);

const scoped = `a.notebook_id = $1 AND a.user_id = $2 AND a.deleted_at IS NULL
  AND a.content ? 'knowledgeVersion' AND EXISTS (
    SELECT 1 FROM notebooks n WHERE n.id = a.notebook_id AND n.owner_id = $2 AND n.deleted_at IS NULL
  )`;
const artifactData = "(a.content - 'knowledgeVersion') || jsonb_build_object('id', a.id, 'title', a.title, 'createdAt', a.created_at)";
type StoredArtifact = { artifact: StudioArtifact };
type Scope = [notebookId: string, userId: string];
type Handler = RequestHandler<Record<string, string>, unknown, unknown, import('qs').ParsedQs, { scope: Scope }>;

function handle(handler: (...args: Parameters<Handler>) => Promise<void>): Handler {
  return (req, res, next) => { void handler(req, res, next).catch(next); };
}

async function findArtifact(scope: Scope, id: string, type: StudioArtifact['type']) {
  return (await getPool().query<StoredArtifact>(`SELECT ${artifactData} AS artifact FROM artifacts a
    WHERE ${scoped} AND a.id = $3 AND a.artifact_type = $4`, [...scope, id, type])).rows[0]?.artifact;
}

router.use(authenticateToken);
router.use(handle(async (req, res, next) => {
  if (!uuid.safeParse(req.params.notebookId).success) {
    res.status(404).json({ error: 'Notebook not found.' });
    return;
  }
  const userId = (req as typeof req & { userId: string }).userId;
  const result = await getPool().query('SELECT 1 FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL', [req.params.notebookId, userId]);
  if (!result.rowCount) {
    res.status(404).json({ error: 'Notebook not found.' });
    return;
  }
  res.locals.scope = [req.params.notebookId, userId];
  next();
}));

router.get('/', handle(async (_req, res) => {
  const { rows } = await getPool().query<StoredArtifact>(`SELECT ${artifactData} AS artifact FROM artifacts a
    WHERE ${scoped} ORDER BY a.created_at DESC, a.id DESC`, res.locals.scope);
  res.json(rows.map(row => row.artifact));
}));

router.patch('/:id', handle(async (req, res) => {
  const update = z.union([
    z.object({ title: z.string().trim().min(1).max(200) }).strict(),
    z.object({ feedback: z.enum(['good', 'bad']) }).strict(),
  ]).safeParse(req.body);
  if (!uuid.safeParse(req.params.id).success || !update.success) {
    res.status(400).json({ error: 'Choose a title or report rating.' });
    return;
  }
  const title = 'title' in update.data ? update.data.title : null;
  const feedback = 'feedback' in update.data ? update.data.feedback : null;
  const { rows } = await getPool().query<StoredArtifact>(`UPDATE artifacts a SET title = COALESCE($4, a.title),
    content = CASE WHEN $5::text IS NULL THEN a.content ELSE a.content || jsonb_build_object('feedback', $5::text) END,
    updated_at = NOW() WHERE ${scoped} AND a.id = $3 AND ($5::text IS NULL OR a.artifact_type = 'reports')
    RETURNING ${artifactData} AS artifact`, [...res.locals.scope, req.params.id, title, feedback]);
  if (rows[0]) res.json(rows[0].artifact);
  else res.status(404).json({ error: 'Studio output not found.' });
}));

router.delete('/:id', handle(async (req, res) => {
  if (!uuid.safeParse(req.params.id).success) { res.sendStatus(404); return; }
  const result = await getPool().query(`UPDATE artifacts a SET deleted_at = NOW() WHERE ${scoped} AND a.id = $3`, [...res.locals.scope, req.params.id]);
  res.sendStatus(result.rowCount ? 204 : 404);
}));

function send(res: Response, payload: object) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

router.post('/generate', handle(async (req, res) => {
  const parsed = input.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Check the generation settings and try again.' });
    return;
  }
  const request = parsed.data;
  const scope: [string, string] = res.locals.scope;
  const replace = request.type === 'expand' ? request : request.replace;
  const type = request.type === 'expand' ? 'mind-map' : request.type;
  const signal = AbortSignal.any([AbortSignal.timeout(180_000), disconnectSignal(res)]);
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  try {
    const pool = getPool();
    const artifactId = replace?.id ?? (request.type === 'expand' ? request.id : request.requestId);
    const resultVersion = request.type === 'expand' ? randomUUID() : request.requestId;
    const previous = await findArtifact(scope, artifactId, type);
    if (previous?.version === resultVersion) {
      res.type('text/event-stream').set('Cache-Control', 'no-cache, no-transform');
      send(res, { artifact: previous });
      res.end();
      return;
    }
    if (replace && previous?.version !== replace.version) {
      res.status(409).json({ error: 'This output has changed. Reopen it from Studio and try again.' });
      return;
    }
    const oldMap = previous?.type === 'mind-map' ? previous : undefined;
    const node = request.type === 'expand' && oldMap?.data.nodes[request.target];
    if (request.type === 'expand' && (!node || !oldMap || oldMap.data.nodes.length >= MAX_MAP_NODES)) {
      res.status(422).json({ error: 'This topic cannot be expanded further.' });
      return;
    }
    const topic = request.type === 'reports' ? request.settings.topic : request.type === 'mind-map' ? request.topic : oldMap!.topic;
    const language = request.type === 'expand' ? oldMap!.language : request.language;
    const sourceIds = request.type === 'expand' ? oldMap!.sourceIds : request.sourceIds;
    res.type('text/event-stream').set('Cache-Control', 'no-cache, no-transform').set('X-Accel-Buffering', 'no');
    send(res, { stage: 'Finding evidence in your notebook' });
    heartbeat = setInterval(() => { if (!signal.aborted) res.write(': working\n\n'); }, 15_000);
    heartbeat.unref();
    const client = await pool.connect();
    let evidence;
    try {
      const focus = node ? `${node.label} ${node.detail}` : topic;
      evidence = await studioEvidence(client, scope[0], { topic: focus, sourceIds });
    } finally { client.release(); }
    signal.throwIfAborted();
    send(res, { stage: request.type === 'reports' ? 'Writing the report and checking its structure' : 'Organizing concepts and source references' });
    let references = referenceList(evidence);
    let details;
    let title;
    let content;
    if (request.type === 'reports') {
      const report = await generateReport(request.settings, language, evidence, signal);
      title = report.title;
      details = { data: { sections: report.sections }, settings: request.settings };
      content = reportMarkdown(title, details.data, references);
    } else {
      let data;
      if (request.type === 'expand' && oldMap) {
        const children = await expandMap(oldMap.data, request.target, language, evidence, signal);
        if (!children.length) {
          send(res, { artifact: oldMap, notice: 'The selected sources did not yield any additional concepts for this topic.' });
          res.end();
          return;
        }
        const merged = [...oldMap.references];
        const excerptKey = (item: typeof merged[number]) => JSON.stringify([item.chunkId, item.excerpt]);
        const savedRefs = new Map(merged.map((item, index) => [excerptKey(item), index + 1]));
        const nodes = children.map(child => ({
          ...child,
          parent: request.target,
          refs: child.refs.map(ref => {
            const item = references[ref - 1];
            const key = excerptKey(item);
            const existing = savedRefs.get(key);
            if (existing) return existing;
            merged.push(item);
            savedRefs.set(key, merged.length);
            return merged.length;
          }),
        }));
        references = merged;
        data = { nodes: [...oldMap.data.nodes, ...nodes] };
      } else data = await generateMap(topic, language, evidence, signal);
      title = request.type === 'expand' && previous ? previous.title : data.nodes[0].label;
      details = { data };
      content = mapMarkdown(data, references);
    }
    signal.throwIfAborted();
    send(res, { stage: 'Saving to Studio' });
    const payload = JSON.stringify({ knowledgeVersion: 1, version: resultVersion, type, language, sourceIds, topic, references, content, ...details });
    const stored = replace
      ? await pool.query<StoredArtifact>(`UPDATE artifacts a SET title = CASE WHEN $8 THEN a.title ELSE $6 END,
          content = $7::jsonb, source_ids = $9, updated_at = NOW()
          WHERE ${scoped} AND a.id = $3 AND a.content->>'version' = $4 AND a.artifact_type = $5
          RETURNING ${artifactData} AS artifact`, [...scope, replace.id, replace.version, type, title, payload, request.type === 'expand', sourceIds])
      : await pool.query<StoredArtifact>(`INSERT INTO artifacts AS a (notebook_id, user_id, artifact_type, title, content, status, source_ids, id)
          SELECT id, owner_id, $3, $4, $5::jsonb, 'completed', $6, $7 FROM notebooks
          WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL
          ON CONFLICT (id) DO NOTHING RETURNING ${artifactData} AS artifact`, [...scope, type, title, payload, sourceIds, artifactId]);
    const saved = stored.rows[0]?.artifact ?? await findArtifact(scope, artifactId, type);
    if (saved?.version === resultVersion) send(res, { artifact: saved });
    else send(res, { error: 'This output changed while it was generating. Reopen Studio and try again.' });
    res.end();
  } catch (error) {
    if (res.destroyed) return;
    logger.error('Studio knowledge generation failed', { error: error instanceof Error ? error.message : String(error) });
    const empty = error instanceof Error && error.message === 'Add a ready source before generating media.';
    const message = empty ? 'Add a source and wait for processing to finish, then try again.'
      : signal.aborted ? 'Generation timed out. Try again with a narrower topic.'
        : 'Studio could not generate or save this output. Check your configured AI provider and try again.';
    if (res.headersSent) { send(res, { error: message }); res.end(); }
    else res.status(empty ? 422 : 502).json({ error: message });
  } finally { clearInterval(heartbeat); }
}));

function disconnectSignal(res: Response) {
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  return controller.signal;
}

export default router;

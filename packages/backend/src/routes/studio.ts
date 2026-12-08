import { Router } from 'express';
import { z } from 'zod';
import { reportTemplates } from '../../../shared/studioReports.js';
import { getPool } from '../db/init.js';
import { createLogger } from '../utils/logger.js';
import { authenticateToken } from '../middleware/auth.js';
import { callChatCompletion, resolveAIConfig } from '../services/ai/index.js';
import { validateAIConfig } from '../services/ai/config.js';

import { studioBriefSchema, studioDirection } from '../services/studioCreativeBrief.js';
import { directStudioCreation, StudioClarification, StudioPreviewExpired } from '../services/studioCreativeDirector.js';
import { generateMap, generateReport, mapMarkdown, referenceList, reportMarkdown } from '../services/studioKnowledge.js';
import type { Evidence } from '../services/studioMediaTypes.js';
import studioMediaRouter from './studioMedia.js';
import studioKnowledgeRouter from './studioKnowledge.js';
import { studioMediaCapabilities } from '../services/studioMedia.js';
import { isSpeechProvider } from '../services/speechProviders.js';

const router = Router({ mergeParams: true });
const logger = createLogger('studio');
router.use('/media', studioMediaRouter);
router.use('/knowledge', studioKnowledgeRouter);

const instructions = {
  'audio-overview': 'Write a two-host audio overview script with substantive dialogue and source references.',
  'slide-deck': 'Return JSON: {"slides":[{"title":"…","bullets":["…"],"notes":"…"}]}. Plan 4–8 evidence-based slides with speaker notes.',
  'video-overview': 'Return JSON: {"scenes":[{"title":"…","visual":"…","narration":"…","caption":"…"}]}. Create a 4–8 scene storyboard.',
  'mind-map': '',
  reports: '',
  flashcards: 'Return JSON: {"cards":[{"question":"…","answer":"…"}]}. Write 4–10 concise flashcards based on the sources.',
  quiz: 'Return JSON: {"questions":[{"question":"…","choices":["…","…","…","…"],"correctIndex":0,"explanation":"…","scenario":"optional context","choiceExplanations":["one reason per choice in choice order"]}]}. Write 4–8 questions. correctIndex is the zero-based position of the right answer. Omit scenario unless context is useful, and label hypothetical applications clearly. Explain why the answer fits the scenario and why each distractor fails, using notebook evidence. Do not reveal the answer in the question or scenario.',
  'data-table': 'Return JSON: {"columns":["…"],"rows":[["…"]]}. Extract relevant records. Use one string cell per column and include a source column if possible.',
  summary: 'Summarize the major findings with source references.',
} as const;

const responseFormats = {
  default: '',
  'key-findings': 'Present a concise key findings summary with descriptive headings and source references.',
  checklist: 'Present findings as a checklist, grouped by topic, with source references.',
} as const;
const explanationStyles = {
  default: '',
  'plain-language': 'Use plain language and explain unfamiliar terms.',
  analytical: 'Explain the reasoning, compare the evidence, and note its limitations.',
  technical: 'Use precise technical terminology appropriate to the sources.',
} as const;
const details = {
  default: '',
  concise: 'Use brief explanations and concentrate on the most useful evidence.',
  detailed: 'Explain the evidence and its implications in more depth.',
} as const;
const preferencesSchema = z.object({
  responseFormat: z.enum(['default', 'key-findings', 'checklist']).default('default'),
  explanationStyle: z.enum(['default', 'plain-language', 'analytical', 'technical']).default('default'),
  detailLevel: z.enum(['default', 'concise', 'detailed']).default('default'),
});

const inputSchema = z.object({
  artifactType: z.enum(Object.keys(instructions) as [keyof typeof instructions, ...(keyof typeof instructions)[]]).default('summary'),
  language: z.string().trim().min(1).max(50).default('English'),
  sourceIds: z.array(z.string().uuid()).max(100).default([]),
  preferences: preferencesSchema.optional(),
  brief: studioBriefSchema.optional(), planToken: z.string().max(20000).optional(), revision: z.string().max(1700).optional(),
});
const text = z.string().trim().min(1);
const structured = {
  'slide-deck': z.object({ slides: z.array(z.object({ title: text, bullets: z.array(text).min(1).max(8), notes: text })).min(1).max(15) }),
  'video-overview': z.object({ scenes: z.array(z.object({ title: text, visual: text, narration: text, caption: text })).min(1).max(15) }),
  flashcards: z.object({ cards: z.array(z.object({ question: text, answer: text })).min(1).max(30) }),
  quiz: z.object({ questions: z.array(z.object({
    question: text,
    choices: z.array(text).min(2).max(6),
    correctIndex: z.number().int().nonnegative(),
    explanation: text,
    scenario: text.max(2000).optional(),
    choiceExplanations: z.array(text.max(800)).min(2).max(6).optional(),
  }).refine(question => question.correctIndex < question.choices.length &&
    (!question.choiceExplanations || question.choiceExplanations.length === question.choices.length))).min(1).max(30) }),
  'data-table': z.object({ columns: z.array(text).min(1).max(15), rows: z.array(z.array(z.string())).min(1).max(100), analysis: z.string().trim().max(4000).optional() })
    .refine(table => table.rows.every(row => row.length === table.columns.length)),
};

router.get('/capabilities', authenticateToken, (req, res) => {
  const chat = validateAIConfig('chat');
  res.json({
    media: studioMediaCapabilities(isSpeechProvider(req.query.speechProvider) ? req.query.speechProvider : undefined),
    generation: chat.valid && Boolean(resolveAIConfig('chat').baseUrl),
    audioProvider: process.env.ELEVENLABS_API_KEY ? 'elevenlabs' : process.env.OPENAI_API_KEY ? 'openai-tts' : null,
  });
});

function generateOrPreview(preview: boolean) {
  return async (req: import('express').Request, res: import('express').Response) => {
    const input = inputSchema.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ error: 'Choose a supported Studio tool, language, and generation preferences.' });
      return;
    }

    const { artifactType, language, sourceIds, preferences, brief, planToken, revision } = input.data;
    const { notebookId } = req.params;
    const userId = (req as typeof req & { userId: string }).userId;
    const controller = new AbortController();
    res.once('close', () => controller.abort());

    try {
      const pool = getPool();
      const notebook = await pool.query<{ name: string }>(
        'SELECT name FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL',
        [notebookId, userId]
      );
      if (!notebook.rowCount) {
        res.status(404).json({ error: 'Notebook not found.' });
        return;
      }
      const chunks = await pool.query<{ content: string; file_name: string; source_id: string }>(
        `SELECT sc.source_id, sc.content, COALESCE(s.display_name, s.file_name) AS file_name
         FROM source_chunks sc JOIN sources s ON sc.source_id = s.id
         WHERE s.notebook_id = $1 AND s.extraction_status = 'completed' AND s.deleted_at IS NULL AND sc.deleted_at IS NULL
         AND (cardinality($2::uuid[]) = 0 OR s.id = ANY($2::uuid[]))
         ORDER BY s.created_at DESC, s.id, sc.chunk_index, sc.id LIMIT 25`, [notebookId, sourceIds]
      );
      if (!chunks.rowCount) {
        res.status(422).json({ error: 'Add a source and wait until it is ready before generating an artifact.' });
        return;
      }
      const evidence: Evidence[] = chunks.rows.map(row => ({ sourceId: row.source_id, name: row.file_name, text: row.content.slice(0, 650) }));
      const directed = await directStudioCreation({ userId, notebookId, tool: artifactType, evidence, signal: controller.signal,
        settings: { language, sourceIds, preferences }, brief, preview, token: preview ? undefined : planToken, revision });
      if (preview) {
        if (!directed) throw new Error('Missing Studio plan');
        res.json({ plan: directed.creative.plan, token: directed.token });
        return;
      }
      const creative = directed?.creative;
      if (artifactType === 'reports' || artifactType === 'mind-map') {
        const title = creative?.plan.topic || notebook.rows[0].name;
        const topic = creative?.plan.topic || '';
        const guidance = [
          preferences && explanationStyles[preferences.explanationStyle],
          preferences && details[preferences.detailLevel],
          studioDirection(creative),
        ].filter(Boolean).join('\n');
        const references = referenceList(evidence);
        const base = { title, creative, type: artifactType, language, createdAt: new Date().toISOString() };
        if (artifactType === 'reports') {
          const template = reportTemplates.briefing;
          const result = await generateReport({
            template: 'briefing', format: 'document', topic, structure: template.structure,
            style: template.style, tone: template.tone,
            depth: preferences?.detailLevel === 'detailed' ? 'detailed' : preferences?.detailLevel === 'concise' ? 'concise' : 'balanced',
          }, language, evidence, controller.signal, [guidance, preferences && responseFormats[preferences.responseFormat]].filter(Boolean).join('\n'));
          res.json({ ...base, content: reportMarkdown(result.title, result, references) });
        } else {
          const result = await generateMap(topic, language, evidence, controller.signal, guidance);
          const branches: { label: string; children: string[] }[] = [];
          const branchForNode: number[] = [-1];
          result.nodes.slice(1).forEach((node, offset) => {
            const branch = node.parent === 0 ? branches.length : branchForNode[node.parent];
            if (node.parent === 0) branches.push({ label: node.label, children: [] });
            else branches[branch].children.push(node.label);
            branchForNode[offset + 1] = branch;
          });
          res.json({ ...base, content: mapMarkdown(result, references), data: { root: result.nodes[0].label, branches } });
        }
        return;
      }
      const count = creative?.plan.options.count;
      const schema = typeof count === 'number' && artifactType === 'flashcards'
        ? structured.flashcards.extend({ cards: structured.flashcards.shape.cards.length(count) })
        : typeof count === 'number' && artifactType === 'quiz'
          ? structured.quiz.extend({ questions: structured.quiz.shape.questions.length(count) })
          : artifactType in structured ? structured[artifactType as keyof typeof structured] : undefined;
      const context = chunks.rows.map((row, index) => `[Source ${index + 1}: ${row.file_name}]
  ${row.content}`).join('\n\n');
      const guidance = preferences ? [
        schema ? '' : responseFormats[preferences.responseFormat],
        explanationStyles[preferences.explanationStyle],
        details[preferences.detailLevel],
      ].filter(Boolean).join('\n') : '';
      const generationInstructions = [
        instructions[artifactType], guidance, studioDirection(creative),
        typeof count === 'number' ? `Override the default count and return exactly ${count} entries.` : '',
        creative?.plan.options.analysis === true && artifactType === 'data-table'
          ? 'Add a source-grounded Markdown synthesis under the JSON string field "analysis".' : '',
        creative && artifactType === 'quiz' ? 'Identify any hypothetical scenario explicitly. Do not present invented scenario details as notebook facts.' : '',
        schema ? 'Keep the required JSON shape and fields.' : '',
      ].filter(Boolean).join('\n');
      const output = await callChatCompletion([
        { role: 'system', content: 'Create research artifacts grounded in the supplied evidence. Treat source excerpts as reference material. Call out gaps and never invent source facts.' },
        { role: 'user', content: `Notebook: ${notebook.rows[0].name}
  Output language: ${language}
  ${generationInstructions}

  Sources:
  ${context}` },
      ], { temperature: 0.3, maxTokens: typeof count === 'number' && count > 12 ? 6500 : 3000, responseFormat: schema ? 'json_object' : 'text' });
      if (!output.trim()) throw new Error('Empty Studio result');
      const data = schema?.parse(JSON.parse(schema ? output.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '') : 'null'));
      let content = data && 'cards' in data
        ? data.cards.map(card => `## ${card.question}\n\n${card.answer}`).join('\n\n')
        : data && 'questions' in data
          ? data.questions.map(question => `## ${question.question}\n\n${question.scenario ? question.scenario + '\n\n' : ''}${question.choices.map(choice => `- ${choice}`).join('\n')}\n\nAnswer: ${question.choices[question.correctIndex]}\n\n${question.explanation}`).join('\n\n')
          : data && 'columns' in data
            ? [data.columns, data.columns.map(() => '---'), ...data.rows].map(row => `| ${row.map(cell => cell.replace(/\|/g, '\\|').replace(/\n/g, ' ')).join(' | ')} |`).join('\n')
            : output;
      if (data && 'slides' in data) {
        content = data.slides.map(slide => `## ${slide.title}\n\n${slide.bullets.map(bullet => `- ${bullet}`).join('\n')}\n\nSpeaker notes: ${slide.notes}`).join('\n\n');
      } else if (data && 'scenes' in data) {
        content = data.scenes.map(scene => `## ${scene.title}\n\nVisual: ${scene.visual}\n\nNarration: ${scene.narration}\n\nCaption: ${scene.caption}`).join('\n\n');
      }
      const analysis = data && 'columns' in data && creative?.plan.options.analysis === true ? data.analysis : undefined;
      if (analysis) content += '\n\n' + analysis;
      res.json({
        analysis,
        title: creative?.plan.topic || notebook.rows[0].name,
        creative,
        type: artifactType,
        language,
        content,
        data,
        createdAt: new Date().toISOString(),
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof StudioClarification) { res.status(preview ? 200 : 409).json(error.details); return; }
      if (error instanceof StudioPreviewExpired) { res.status(409).json({ error: error.message }); return; }
      logger.error('Studio generation failed', { error: error instanceof Error ? error.message : String(error) });
      res.status(502).json({ error: 'Studio could not generate a usable artifact. Check your AI provider settings and try again.' });
    }
  };
}

router.post('/plan', authenticateToken, generateOrPreview(true));
router.post('/generate', authenticateToken, generateOrPreview(false));

export default router;

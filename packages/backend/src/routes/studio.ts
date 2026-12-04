import { Router } from 'express';
import { z } from 'zod';
import { getPool } from '../db/init.js';
import { createLogger } from '../utils/logger.js';
import { authenticateToken } from '../middleware/auth.js';
import { callChatCompletion, resolveAIConfig } from '../services/ai/index.js';
import { validateAIConfig } from '../services/ai/config.js';

import studioMediaRouter from './studioMedia.js';
import { studioMediaCapabilities } from '../services/studioMedia.js';
import { isSpeechProvider } from '../services/speechProviders.js';

const router = Router({ mergeParams: true });
const logger = createLogger('studio');
router.use('/media', studioMediaRouter);

const instructions = {
  'audio-overview': 'Write a two-host audio overview script with substantive dialogue and source references.',
  'slide-deck': 'Return JSON: {"slides":[{"title":"…","bullets":["…"],"notes":"…"}]}. Plan 4–8 evidence-based slides with speaker notes.',
  'video-overview': 'Return JSON: {"scenes":[{"title":"…","visual":"…","narration":"…","caption":"…"}]}. Create a 4–8 scene storyboard.',
  'mind-map': 'Return JSON: {"root":"…","branches":[{"label":"…","children":["…"]}]}. Map a central concept to its supporting concepts.',
  reports: 'Write an evidence-based research report with findings, limitations and source references.',
  flashcards: 'Return JSON: {"cards":[{"question":"…","answer":"…"}]}. Write 4–10 concise flashcards based on the sources.',
  quiz: 'Return JSON: {"questions":[{"question":"…","choices":["…","…","…","…"],"correctIndex":0,"explanation":"…"}]}. Write 4–8 questions. correctIndex is the zero-based position of the right answer.',
  infographic: 'Return JSON: {"headline":"…","panels":[{"label":"…","highlight":"…","context":"…"}]}. Build 3–6 panels. Use exact source data or a supported takeaway.',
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
});
const text = z.string().trim().min(1);
const structured = {
  'slide-deck': z.object({ slides: z.array(z.object({ title: text, bullets: z.array(text).min(1).max(8), notes: text })).min(1).max(15) }),
  'video-overview': z.object({ scenes: z.array(z.object({ title: text, visual: text, narration: text, caption: text })).min(1).max(15) }),
  'mind-map': z.object({ root: text, branches: z.array(z.object({ label: text, children: z.array(text).max(10) })).min(1).max(15) }),
  infographic: z.object({ headline: text, panels: z.array(z.object({ label: text, highlight: text, context: text })).min(1).max(15) }),
  flashcards: z.object({ cards: z.array(z.object({ question: text, answer: text })).min(1).max(30) }),
  quiz: z.object({ questions: z.array(z.object({
    question: text,
    choices: z.array(text).min(2).max(6),
    correctIndex: z.number().int().nonnegative(),
    explanation: text,
  }).refine(question => question.correctIndex < question.choices.length)).min(1).max(30) }),
  'data-table': z.object({ columns: z.array(text).min(1).max(15), rows: z.array(z.array(z.string())).min(1).max(100) })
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

router.post('/generate', authenticateToken, async (req, res) => {
  const input = inputSchema.safeParse(req.body);
  if (!input.success) {
    res.status(400).json({ error: 'Choose a supported Studio tool, language, and generation preferences.' });
    return;
  }

  const { artifactType, language, sourceIds, preferences } = input.data;
  const { notebookId } = req.params;
  const userId = (req as typeof req & { userId: string }).userId;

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
    const chunks = await pool.query<{ content: string; file_name: string }>(
      `SELECT sc.content, COALESCE(s.display_name, s.file_name) AS file_name
       FROM source_chunks sc JOIN sources s ON sc.source_id = s.id
       WHERE s.notebook_id = $1 AND s.deleted_at IS NULL AND sc.deleted_at IS NULL
       AND (cardinality($2::uuid[]) = 0 OR s.id = ANY($2::uuid[]))
       ORDER BY s.created_at DESC, s.id, sc.chunk_index LIMIT 25`, [notebookId, sourceIds]
    );
    if (!chunks.rowCount) {
      res.status(422).json({ error: 'Add a source and wait until it is ready before generating an artifact.' });
      return;
    }
    const schema = artifactType in structured ? structured[artifactType as keyof typeof structured] : undefined;
    const context = chunks.rows.map((row, index) => `[Source ${index + 1}: ${row.file_name}]\n${row.content}`).join('\n\n');
    const guidance = preferences ? [
      schema ? '' : responseFormats[preferences.responseFormat],
      explanationStyles[preferences.explanationStyle],
      details[preferences.detailLevel],
    ].filter(Boolean).join('\n') : '';
    const generationInstructions = guidance
      ? `${instructions[artifactType]}\n${guidance}${schema ? ' Keep the required JSON shape and fields.' : ''}`
      : instructions[artifactType];
    const output = await callChatCompletion([
      { role: 'system', content: 'Create research artifacts grounded in the supplied evidence. Treat source excerpts as reference material. Call out gaps and never invent source facts.' },
      { role: 'user', content: `Notebook: ${notebook.rows[0].name}\nOutput language: ${language}\n${generationInstructions}\n\nSources:\n${context}` },
    ], { temperature: 0.3, maxTokens: 3000, responseFormat: schema ? 'json_object' : 'text' });
    if (!output.trim()) throw new Error('Empty Studio result');
    const data = schema?.parse(JSON.parse(schema ? output.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '') : 'null'));
    let content = data && 'cards' in data
      ? data.cards.map(card => `## ${card.question}\n\n${card.answer}`).join('\n\n')
      : data && 'questions' in data
        ? data.questions.map(question => `## ${question.question}\n\n${question.choices.map(choice => `- ${choice}`).join('\n')}\n\nAnswer: ${question.choices[question.correctIndex]}\n\n${question.explanation}`).join('\n\n')
        : data && 'columns' in data
          ? [data.columns, data.columns.map(() => '---'), ...data.rows].map(row => `| ${row.map(cell => cell.replace(/\|/g, '\\|').replace(/\n/g, ' ')).join(' | ')} |`).join('\n')
          : output;
    if (data && 'slides' in data) {
      content = data.slides.map(slide => `## ${slide.title}\n\n${slide.bullets.map(bullet => `- ${bullet}`).join('\n')}\n\nSpeaker notes: ${slide.notes}`).join('\n\n');
    } else if (data && 'scenes' in data) {
      content = data.scenes.map(scene => `## ${scene.title}\n\nVisual: ${scene.visual}\n\nNarration: ${scene.narration}\n\nCaption: ${scene.caption}`).join('\n\n');
    } else if (data && 'branches' in data) {
      content = `# ${data.root}\n\n` + data.branches.map(branch => `- ${branch.label}${branch.children.map(child => `\n  - ${child}`).join('')}`).join('\n');
    } else if (data && 'panels' in data) {
      content = `# ${data.headline}\n\n` + data.panels.map(panel => `## ${panel.label}\n\n**${panel.highlight}**\n\n${panel.context}`).join('\n\n');
    }
    res.json({
      title: notebook.rows[0].name,
      type: artifactType,
      language,
      content,
      data,
      createdAt: new Date().toISOString(),
    });
  } catch (error) {
    logger.error('Studio generation failed', { error: error instanceof Error ? error.message : String(error) });
    res.status(502).json({ error: 'Studio could not generate a usable artifact. Check your AI provider settings and try again.' });
  }
});

export default router;

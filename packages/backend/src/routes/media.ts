import { Router, Request, Response } from 'express';
import path from 'node:path';
import { getPool } from '../db/init.js';
import { createLogger } from '../utils/logger.js';
import { authenticateToken } from '../middleware/auth.js';
import { v4 as uuidv4 } from 'uuid';
import { enqueueJob } from '../services/jobQueue.js';
import { generateEmbedding } from '../services/embeddings.js';
import { callChatCompletion } from '../services/ai/index.js';

const router = Router({ mergeParams: true });
const logger = createLogger('media');

// ==================== AUDIO GENERATION (TTS) ====================

// Generate audio from text (ElevenLabs, OpenAI TTS, etc.)
router.post('/audio', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const {
      text,
      voiceId,
      provider = 'elevenlabs',
      model = 'eleven_monolingual_v1',
      voiceSettings = { stability: 0.5, similarityBoost: 0.75 },
      artifactId,
      sourceIds = []
    } = req.body;

    if (typeof text !== 'string' || !text.trim() || text.length > 50000) {
      res.status(400).json({ error: 'Text is required and must be under 50,000 characters' });
      return;
    }

    if (!['elevenlabs', 'openai-tts'].includes(provider)) {
      res.status(400).json({ error: 'Unsupported audio provider' });
      return;
    }

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify notebook access
      const accessResult = await client.query(
        `SELECT 1 FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL`,
        [notebookId, userId]
      );

      if (accessResult.rows.length === 0) {
        res.status(404).json({ error: 'Notebook not found' });
        return;
      }

      const jobId = uuidv4();
      await client.query(
        `INSERT INTO media_generation_jobs
         (id, user_id, notebook_id, media_type, provider, model, input_text, voice_id, voice_settings, options, artifact_id, status)
         VALUES ($1, $2, $3, 'audio', $4, $5, $6, $7, $8, $9, (SELECT id FROM artifacts WHERE id = $10 AND notebook_id = $3), 'pending')
         RETURNING *`,
        [jobId, userId, notebookId, provider, model, text, voiceId || null, JSON.stringify(voiceSettings), JSON.stringify({ sourceIds }), artifactId || null]
      );

      if (artifactId) {
        await client.query(
          `UPDATE artifacts SET status = 'generating'
           WHERE id = (SELECT artifact_id FROM media_generation_jobs WHERE id = $1)`,
          [jobId]
        );
      }

      try {
        await enqueueJob({
          sourceId: jobId,
          notebookId,
          userId,
          action: 'generate_audio',
          mimeType: 'audio/mpeg',
        });
      } catch (error) {
        await client.query(
          "UPDATE media_generation_jobs SET status = 'failed', error = $2, completed_at = NOW() WHERE id = $1",
          [jobId, 'Could not queue generation']
        );
        if (artifactId) {
          await client.query(
            `UPDATE artifacts SET status = 'failed'
             WHERE id = (SELECT artifact_id FROM media_generation_jobs WHERE id = $1)`,
            [jobId]
          );
        }
        throw error;
      }

      res.status(201).json({
        jobId,
        status: 'pending',
        estimatedDuration: Math.ceil(text.length / 15), // ~15 chars per second
      });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to create audio generation job', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to create audio generation job' });
  }
});

// Get audio generation job status
router.get('/audio/:jobId', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, jobId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      const result = await client.query(
        `SELECT * FROM media_generation_jobs WHERE id = $1 AND notebook_id = $2 AND user_id = $3 AND media_type = 'audio'`,
        [jobId, notebookId, userId]
      );

      if (result.rows.length === 0) {
        res.status(404).json({ error: 'Audio generation job not found' });
        return;
      }

      res.json(result.rows[0]);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get audio job', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to get audio job' });
  }
});

router.get('/audio/:jobId/file', authenticateToken, async (req, res, next) => {
  const { notebookId, jobId } = req.params;
  try {
    const result = await getPool().query(
      `SELECT m.id FROM media_generation_jobs m
       JOIN notebooks n ON n.id = m.notebook_id
       WHERE m.id = $1 AND m.notebook_id = $2 AND m.user_id = $3
         AND n.owner_id = $3 AND n.deleted_at IS NULL
         AND m.media_type = 'audio' AND m.status = 'completed'`,
      [jobId, notebookId, (req as any).userId]
    );
    if (!result.rowCount) {
      res.status(404).json({ error: 'Audio file not found' });
      return;
    }
    res.sendFile(`${result.rows[0].id}.mp3`, { root: path.resolve('generated/audio') }, error => {
      if (error) next(error);
    });
  } catch (error) {
    next(error);
  }
});

// List audio generation jobs
router.get('/audio', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const { limit = 20, offset = 0, status } = req.query;

    const pool = getPool();
    const client = await pool.connect();

    try {
      let query = `SELECT * FROM media_generation_jobs WHERE user_id = $1 AND notebook_id = $2 AND media_type = 'audio'`;
      const params: any[] = [userId, notebookId];

      if (status) {
        query += ` AND status = $3`;
        params.push(status);
      }

      query += ` ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
      params.push(Number(limit), Number(offset));

      const result = await client.query(query, params);
      res.json(result.rows);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to list audio jobs', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to list audio jobs' });
  }
});

// ==================== VIDEO GENERATION ====================

// Generate video from script/storyboard
router.post('/video', authenticateToken, (_req, res) => {
  res.status(501).json({ error: 'Video generation is not available yet' });
});

// Get video generation job status
router.get('/video/:jobId', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, jobId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      const result = await client.query(
        `SELECT * FROM media_generation_jobs WHERE id = $1 AND notebook_id = $2 AND user_id = $3 AND media_type = 'video'`,
        [jobId, notebookId, userId]
      );

      if (result.rows.length === 0) {
        res.status(404).json({ error: 'Video generation job not found' });
        return;
      }

      res.json(result.rows[0]);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get video job', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to get video job' });
  }
});

// ==================== IMAGE GENERATION ====================

// Generate image from prompt
router.post('/image', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const {
      prompt,
      negativePrompt,
      provider = 'openai',
      model = 'dall-e-3',
      width = 1024,
      height = 1024,
      steps = 28,
      cfgScale = 3.5,
      seed,
      sampler = 'euler',
      count = 1,
      sourceIds = []
    } = req.body;

    if (provider !== 'openai') {
      res.status(501).json({ error: 'This image provider is not available yet' });
      return;
    }

    if (!prompt) {
      res.status(400).json({ error: 'Prompt is required' });
      return;
    }

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify access
      const accessResult = await client.query(
        `SELECT 1 FROM notebooks WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL`,
        [notebookId, userId]
      );

      if (accessResult.rows.length === 0) {
        res.status(404).json({ error: 'Notebook not found' });
        return;
      }

      const jobId = uuidv4();
      await client.query(
        `INSERT INTO image_generations
         (id, user_id, notebook_id, prompt, negative_prompt, provider, model, width, height, steps, cfg_scale, seed, sampler, options, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'pending')
         RETURNING *`,
        [jobId, userId, notebookId, prompt, negativePrompt || null, provider, model, width, height, steps, cfgScale, seed ?? null, sampler, JSON.stringify({ sourceIds })]
      );

      // Enqueue image generation job
      try {
        await enqueueJob({
          sourceId: jobId,
          notebookId,
          userId,
          action: 'generate_image',
          mimeType: 'image/png',
        });
      } catch (error) {
        await client.query(
          "UPDATE image_generations SET status = 'failed', error = $2, completed_at = NOW() WHERE id = $1",
          [jobId, 'Could not queue generation']
        );
        throw error;
      }

      res.status(201).json({ jobId, status: 'pending' });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to create image generation job', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to create image generation job' });
  }
});

// Get image generation job status
router.get('/image/:jobId', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, jobId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      const result = await client.query(
        `SELECT * FROM image_generations WHERE id = $1 AND notebook_id = $2 AND user_id = $3`,
        [jobId, notebookId, userId]
      );

      if (result.rows.length === 0) {
        res.status(404).json({ error: 'Image generation job not found' });
        return;
      }

      res.json(result.rows[0]);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get image job', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to get image job' });
  }
});

// List image generations
router.get('/image', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const { limit = 20, offset = 0, status } = req.query;

    const pool = getPool();
    const client = await pool.connect();

    try {
      let query = `SELECT * FROM image_generations WHERE user_id = $1 AND notebook_id = $2`;
      const params: any[] = [userId, notebookId];

      if (status) {
        query += ` AND status = $3`;
        params.push(status);
      }

      query += ` ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
      params.push(Number(limit), Number(offset));

      const result = await client.query(query, params);
      res.json(result.rows);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to list image generations', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to list image generations' });
  }
});

// ==================== MEDIA WORKER HELPERS ====================

// These would be called by the worker process
export async function processAudioJob(jobId: string): Promise<void> {
  const pool = getPool();
  const client = await pool.connect();

  try {
    const jobResult = await client.query(
      `SELECT * FROM media_generation_jobs WHERE id = $1`,
      [jobId]
    );

    if (jobResult.rows.length === 0) return;
    const job = jobResult.rows[0];

    await client.query(
      `UPDATE media_generation_jobs SET status = 'processing', started_at = NOW() WHERE id = $1`,
      [jobId]
    );

    let audioUrl: string;
    let duration: number;

    if (job.provider === 'elevenlabs') {
      const result = await generateElevenLabsAudio(job);
      audioUrl = result.url;
      duration = result.duration;
    } else if (job.provider === 'openai-tts') {
      const result = await generateOpenAITTSAudio(job);
      audioUrl = result.url;
      duration = result.duration;
    } else {
      throw new Error(`Unsupported TTS provider: ${job.provider}`);
    }

    await client.query(
      `UPDATE media_generation_jobs
       SET status = 'completed', output_url = $1, duration_seconds = $2, completed_at = NOW()
       WHERE id = $3`,
      [audioUrl, duration, jobId]
    );

    // Update linked artifact
    if (job.artifact_id) {
      await client.query(
        `UPDATE artifacts SET status = 'completed', content = jsonb_set(COALESCE(content, '{}'::jsonb), '{audioUrl}', $1) WHERE id = $2`,
        [JSON.stringify(audioUrl), job.artifact_id]
      );
    }

  } catch (error: any) {
    await client.query(
      `UPDATE media_generation_jobs SET status = 'failed', error = $1, completed_at = NOW() WHERE id = $2`,
      [error.message, jobId]
    );
    await client.query(
      `UPDATE artifacts SET status = 'failed' WHERE id = (SELECT artifact_id FROM media_generation_jobs WHERE id = $1)`,
      [jobId]
    );
    logger.error('Audio generation failed', { jobId, error: error.message });
    throw error;
  } finally {
    client.release();
  }
}

async function generateElevenLabsAudio(job: any): Promise<{ url: string; duration: number }> {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) throw new Error('ELEVENLABS_API_KEY not configured');

  const voiceId = job.voice_id || '21m00Tcm4TlvDq8ikWAM'; // Default: Rachel
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Accept': 'audio/mpeg',
      'Content-Type': 'application/json',
      'xi-api-key': apiKey,
    },
    body: JSON.stringify({
      text: job.input_text,
      model_id: job.model,
      voice_settings: job.voice_settings,
    }),
  });

  if (!response.ok) {
    const err = await response.text();
    throw new Error(`ElevenLabs API error: ${err}`);
  }

  const audioBuffer = await response.arrayBuffer();
  const duration = Math.ceil(job.input_text.length / 15); // Estimate

  // Save to storage (simplified - would use S3/local storage in production)
  const fs = await import('fs/promises');
  const path = await import('path');
  const outputDir = path.join(process.cwd(), 'generated', 'audio');
  await fs.mkdir(outputDir, { recursive: true });
  const fileName = `${job.id}.mp3`;
  const filePath = path.join(outputDir, fileName);
  await fs.writeFile(filePath, Buffer.from(audioBuffer));

  return {
    url: `/api/notebooks/${job.notebook_id}/media/audio/${job.id}/file`,
    duration,
  };
}

async function generateOpenAITTSAudio(job: any): Promise<{ url: string; duration: number }> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('OPENAI_API_KEY not configured');

  const response = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: job.model || 'tts-1',
      input: job.input_text,
      voice: job.voice_id || 'alloy',
      response_format: 'mp3',
    }),
  });

  if (!response.ok) {
    const err = await response.text();
    throw new Error(`OpenAI TTS error: ${err}`);
  }

  const audioBuffer = await response.arrayBuffer();
  const duration = Math.ceil(job.input_text.length / 15);

  const fs = await import('fs/promises');
  const path = await import('path');
  const outputDir = path.join(process.cwd(), 'generated', 'audio');
  await fs.mkdir(outputDir, { recursive: true });
  const fileName = `${job.id}.mp3`;
  const filePath = path.join(outputDir, fileName);
  await fs.writeFile(filePath, Buffer.from(audioBuffer));

  return {
    url: `/api/notebooks/${job.notebook_id}/media/audio/${job.id}/file`,
    duration,
  };
}

export async function processVideoJob(jobId: string): Promise<void> {
  await getPool().query(
    "UPDATE media_generation_jobs SET status = 'failed', error = $2, completed_at = NOW() WHERE id = $1",
    [jobId, 'Video generation is not available yet']
  );
  throw new Error('Video generation is not available yet');
}

export async function processImageJob(jobId: string): Promise<void> {
  const pool = getPool();
  const client = await pool.connect();

  try {
    const jobResult = await client.query(
      `SELECT * FROM image_generations WHERE id = $1`,
      [jobId]
    );

    if (jobResult.rows.length === 0) return;
    const job = jobResult.rows[0];

    await client.query(
      `UPDATE image_generations SET status = 'processing' WHERE id = $1`,
      [jobId]
    );

    if (job.provider !== 'openai') throw new Error('This image provider is not available yet');
    const imageUrls = await generateOpenAIImages(job);

    await client.query(
      `UPDATE image_generations
       SET status = 'completed', image_urls = $1, completed_at = NOW()
       WHERE id = $2`,
      [imageUrls, jobId]
    );

  } catch (error: any) {
    await client.query(
      `UPDATE image_generations SET status = 'failed', error = $1, completed_at = NOW() WHERE id = $2`,
      [error.message, jobId]
    );
    logger.error('Image generation failed', { jobId, error: error.message });
    throw error;
  } finally {
    client.release();
  }
}

async function generateOpenAIImages(job: any): Promise<string[]> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('OPENAI_API_KEY not configured');

  const response = await fetch('https://api.openai.com/v1/images/generations', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: job.model || 'dall-e-3',
      prompt: job.prompt,
      n: 1,
      size: `${job.width}x${job.height}`,
      quality: 'hd',
      response_format: 'url',
    }),
  });

  if (!response.ok) {
    const err = await response.text();
    throw new Error(`OpenAI Images error: ${err}`);
  }

  const data = await response.json();
  return data.data.map((d: any) => d.url);
}

export default router;
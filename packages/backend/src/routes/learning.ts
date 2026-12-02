import { Router, Request, Response } from 'express';
import { getPool } from '../db/init.js';
import { createLogger } from '../utils/logger.js';
import { authenticateToken } from '../middleware/auth.js';
import { v4 as uuidv4 } from 'uuid';

const router = Router({ mergeParams: true });
const logger = createLogger('learning');

// ==================== FLASHCARD PROGRESS (Spaced Repetition) ====================

// Get due flashcards for review
router.get('/flashcards/due', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const { limit = 20 } = req.query;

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

      // Get flashcard artifacts
      const artifactsResult = await client.query(
        `SELECT id, title, content FROM artifacts
         WHERE notebook_id = $1 AND artifact_type = 'flashcard' AND deleted_at IS NULL`,
        [notebookId]
      );

      const flashcardIds = artifactsResult.rows.map(r => r.id);
      if (flashcardIds.length === 0) {
        res.json([]);
        return;
      }

      // Get due flashcards (next_review <= now)
      const progressResult = await client.query(
        `SELECT fp.*, a.title as flashcard_title, a.content as flashcard_content
         FROM flashcard_progress fp
         JOIN artifacts a ON fp.flashcard_id = a.id
         WHERE fp.user_id = $1 AND fp.notebook_id = $2
         AND fp.flashcard_id = ANY($3)
         AND fp.next_review <= NOW()
         ORDER BY fp.next_review ASC
         LIMIT $4`,
        [userId, notebookId, flashcardIds, Number(limit)]
      );

      res.json(progressResult.rows);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get due flashcards', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to get due flashcards' });
  }
});

// Record flashcard review
router.post('/flashcards/:flashcardId/review', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, flashcardId } = req.params;
    const userId = (req as any).userId;
    const { rating, timeSpentSeconds } = req.body; // rating: 0=again, 1=hard, 2=good, 3=easy

    if (rating === undefined || rating < 0 || rating > 3) {
      res.status(400).json({ error: 'Rating must be 0 (again), 1 (hard), 2 (good), or 3 (easy)' });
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

      // Verify flashcard exists
      const flashcardResult = await client.query(
        `SELECT id FROM artifacts WHERE id = $1 AND notebook_id = $2 AND artifact_type = 'flashcard' AND deleted_at IS NULL`,
        [flashcardId, notebookId]
      );

      if (flashcardResult.rows.length === 0) {
        res.status(404).json({ error: 'Flashcard not found' });
        return;
      }

      // Get or create progress record
      let progressResult = await client.query(
        `SELECT * FROM flashcard_progress WHERE user_id = $1 AND flashcard_id = $2`,
        [userId, flashcardId]
      );

      let progress;
      if (progressResult.rows.length === 0) {
        // Create new progress record
        const progressId = uuidv4();
        progressResult = await client.query(
          `INSERT INTO flashcard_progress (id, user_id, flashcard_id, notebook_id, ease_factor, interval_days, repetitions, next_review, last_rating)
           VALUES ($1, $2, $3, $4, 2.5, 0, 0, NOW(), $5)
           RETURNING *`,
          [progressId, userId, flashcardId, notebookId, rating]
        );
      }

      progress = progressResult.rows[0];

      // Calculate next interval using SM-2 algorithm
      let { ease_factor, interval_days, repetitions } = progress;

      if (rating === 0) {
        // Again - reset
        repetitions = 0;
        interval_days = 1;
      } else if (rating === 1) {
        // Hard
        if (repetitions === 0) interval_days = 1;
        else if (repetitions === 1) interval_days = 6;
        else interval_days = Math.round(interval_days * 1.2);
        ease_factor = Math.max(1.3, ease_factor - 0.15);
        repetitions++;
      } else if (rating === 2) {
        // Good
        if (repetitions === 0) interval_days = 1;
        else if (repetitions === 1) interval_days = 6;
        else interval_days = Math.round(interval_days * ease_factor);
        ease_factor = ease_factor;
        repetitions++;
      } else if (rating === 3) {
        // Easy
        if (repetitions === 0) interval_days = 1;
        else if (repetitions === 1) interval_days = 6;
        else interval_days = Math.round(interval_days * ease_factor * 1.3);
        ease_factor = ease_factor + 0.15;
        repetitions++;
      }

      const nextReview = new Date(Date.now() + interval_days * 24 * 60 * 60 * 1000);

      // Update progress
      const updateResult = await client.query(
        `INSERT INTO flashcard_progress (id, user_id, flashcard_id, notebook_id, ease_factor, interval_days, repetitions, next_review, last_reviewed, last_rating)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), $9)
         ON CONFLICT (user_id, flashcard_id) DO UPDATE SET
           ease_factor = $5,
           interval_days = $6,
           repetitions = $7,
           next_review = $8,
           last_reviewed = NOW(),
           last_rating = $9,
           updated_at = NOW()
         RETURNING *`,
        [uuidv4(), userId, flashcardId, notebookId, ease_factor, interval_days, repetitions, nextReview, rating]
      );

      // Record learning progress metric
      await client.query(
        `INSERT INTO learning_progress (id, user_id, notebook_id, metric_type, value)
         VALUES ($1, $2, $3, 'flashcards_reviewed', 1)`,
        [uuidv4(), userId, notebookId]
      );

      res.json(updateResult.rows[0]);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to record flashcard review', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to record flashcard review' });
  }
});

// Get flashcard progress stats
router.get('/flashcards/stats', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;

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

      const statsResult = await client.query(
        `SELECT
           COUNT(*) as total_flashcards,
           COUNT(CASE WHEN next_review <= NOW() THEN 1 END) as due_today,
           AVG(ease_factor) as avg_ease_factor,
           SUM(repetitions) as total_reviews
         FROM flashcard_progress
         WHERE user_id = $1 AND notebook_id = $2`,
        [userId, notebookId]
      );

      res.json(statsResult.rows[0]);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get flashcard stats', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to get flashcard stats' });
  }
});

// ==================== QUIZ ATTEMPTS ====================

// Start quiz attempt
router.post('/quizzes/:quizId/attempt', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, quizId } = req.params;
    const userId = (req as any).userId;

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

      // Verify quiz exists
      const quizResult = await client.query(
        `SELECT id, content FROM artifacts WHERE id = $1 AND notebook_id = $2 AND artifact_type = 'quiz' AND deleted_at IS NULL`,
        [quizId, notebookId]
      );

      if (quizResult.rows.length === 0) {
        res.status(404).json({ error: 'Quiz not found' });
        return;
      }

      const attemptId = uuidv4();
      const result = await client.query(
        `INSERT INTO quiz_attempts (id, user_id, quiz_id, notebook_id, answers, status)
         VALUES ($1, $2, $3, $4, '{}', 'in_progress')
         RETURNING *`,
        [attemptId, userId, quizId, notebookId]
      );

      res.status(201).json({
        ...result.rows[0],
        quiz: quizResult.rows[0],
      });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to start quiz attempt', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to start quiz attempt' });
  }
});

// Submit quiz answer
router.post('/quizzes/attempts/:attemptId/answer', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, attemptId } = req.params;
    const userId = (req as any).userId;
    const { questionIndex, answer } = req.body;

    if (questionIndex === undefined || answer === undefined) {
      res.status(400).json({ error: 'questionIndex and answer are required' });
      return;
    }

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify attempt ownership
      const attemptResult = await client.query(
        `SELECT qa.*, a.content as quiz_content
         FROM quiz_attempts qa
         JOIN artifacts a ON qa.quiz_id = a.id
         WHERE qa.id = $1 AND qa.user_id = $2 AND qa.notebook_id = $3`,
        [attemptId, userId, notebookId]
      );

      if (attemptResult.rows.length === 0) {
        res.status(404).json({ error: 'Quiz attempt not found' });
        return;
      }

      const attempt = attemptResult.rows[0];
      const quizContent = attempt.quiz_content;

      // Update answers
      const currentAnswers = attempt.answers || {};
      currentAnswers[questionIndex] = answer;

      await client.query(
        `UPDATE quiz_attempts SET answers = $1 WHERE id = $2`,
        [JSON.stringify(currentAnswers), attemptId]
      );

      res.json({ success: true, answers: currentAnswers });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to submit quiz answer', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to submit quiz answer' });
  }
});

// Complete quiz attempt
router.post('/quizzes/attempts/:attemptId/complete', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, attemptId } = req.params;
    const userId = (req as any).userId;
    const { timeSpentSeconds } = req.body;

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify attempt ownership
      const attemptResult = await client.query(
        `SELECT qa.*, a.content as quiz_content
         FROM quiz_attempts qa
         JOIN artifacts a ON qa.quiz_id = a.id
         WHERE qa.id = $1 AND qa.user_id = $2 AND qa.notebook_id = $3`,
        [attemptId, userId, notebookId]
      );

      if (attemptResult.rows.length === 0) {
        res.status(404).json({ error: 'Quiz attempt not found' });
        return;
      }

      const attempt = attemptResult.rows[0];
      const quizContent = attempt.quiz_content;

      // Parse quiz questions and correct answers
      // Expected format: { questions: [{ question, options, correctAnswer, explanation }] }
      let questions: any[] = [];
      try {
        const parsed = JSON.parse(quizContent);
        questions = parsed.questions || [];
      } catch {
        // Fallback: try to parse from markdown/text
        questions = [];
      }

      // Grade answers
      const userAnswers = attempt.answers || {};
      let correctCount = 0;
      const results = questions.map((q, i) => {
        const userAnswer = userAnswers[i];
        const isCorrect = userAnswer !== undefined && String(userAnswer).trim().toLowerCase() === String(q.correctAnswer).trim().toLowerCase();
        if (isCorrect) correctCount++;
        return {
          questionIndex: i,
          question: q.question,
          userAnswer,
          correctAnswer: q.correctAnswer,
          isCorrect,
          explanation: q.explanation,
        };
      });

      const score = questions.length > 0 ? (correctCount / questions.length) * 100 : 0;

      // Update attempt
      await client.query(
        `UPDATE quiz_attempts
         SET answers = $1, score = $2, correct_count = $3, total_questions = $4,
             time_spent_seconds = $5, status = 'completed', completed_at = NOW()
         WHERE id = $6`,
        [JSON.stringify(userAnswers), score, correctCount, questions.length, timeSpentSeconds || 0, attemptId]
      );

      // Record learning progress
      await client.query(
        `INSERT INTO learning_progress (id, user_id, notebook_id, metric_type, value)
         VALUES ($1, $2, $3, 'quizzes_completed', 1)`,
        [uuidv4(), userId, notebookId]
      );

      res.json({
        attemptId,
        score,
        correctCount,
        totalQuestions: questions.length,
        results,
      });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to complete quiz attempt', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to complete quiz attempt' });
  }
});

// Get quiz attempt history
router.get('/quizzes/:quizId/attempts', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, quizId } = req.params;
    const userId = (req as any).userId;
    const { limit = 10, offset = 0 } = req.query;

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

      const result = await client.query(
        `SELECT id, score, correct_count, total_questions, time_spent_seconds, status, started_at, completed_at
         FROM quiz_attempts
         WHERE user_id = $1 AND notebook_id = $2 AND quiz_id = $3
         ORDER BY started_at DESC
         LIMIT $4 OFFSET $5`,
        [userId, notebookId, quizId, Number(limit), Number(offset)]
      );

      res.json(result.rows);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get quiz attempts', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to get quiz attempts' });
  }
});

// ==================== EXPORT JOBS ====================

// Create export job
router.post('/export', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const { exportType, scope, artifactId, options = {} } = req.body;

    const validExportTypes = ['pdf', 'docx', 'markdown', 'json', 'html', 'anki', 'csv'];
    if (!validExportTypes.includes(exportType)) {
      res.status(400).json({ error: `Invalid export type. Must be one of: ${validExportTypes.join(', ')}` });
      return;
    }

    const validScopes = ['notebook', 'artifact', 'conversation', 'sources'];
    if (!validScopes.includes(scope)) {
      res.status(400).json({ error: `Invalid scope. Must be one of: ${validScopes.join(', ')}` });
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
      const result = await client.query(
        `INSERT INTO export_jobs (id, user_id, notebook_id, artifact_id, export_type, scope, status, options)
         VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7)
         RETURNING *`,
        [jobId, userId, notebookId, artifactId || null, exportType, scope, JSON.stringify(options)]
      );

      // Enqueue export job
      const { enqueueJob } = await import('../services/jobQueue.js');
      await enqueueJob({
        sourceId: jobId, // Reusing sourceId field for export job ID
        notebookId,
        userId,
        action: 'export',
        mimeType: exportType,
      }, 5); // High priority

      res.status(201).json(result.rows[0]);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to create export job', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to create export job' });
  }
});

// Get export job status
router.get('/export/:jobId', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId, jobId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      const result = await client.query(
        `SELECT * FROM export_jobs WHERE id = $1 AND notebook_id = $2 AND user_id = $3`,
        [jobId, notebookId, userId]
      );

      if (result.rows.length === 0) {
        res.status(404).json({ error: 'Export job not found' });
        return;
      }

      res.json(result.rows[0]);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get export job', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to get export job' });
  }
});

// List export jobs
router.get('/export', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const { limit = 20, offset = 0, status } = req.query;

    const pool = getPool();
    const client = await pool.connect();

    try {
      let query = `SELECT * FROM export_jobs WHERE user_id = $1 AND notebook_id = $2`;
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
    logger.error('Failed to list export jobs', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to list export jobs' });
  }
});

// ==================== LEARNING PROGRESS ====================

// Record learning progress metric
router.post('/progress', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const { metricType, value } = req.body;

    const validMetrics = ['study_time_minutes', 'flashcards_reviewed', 'quizzes_completed', 'sources_read'];
    if (!validMetrics.includes(metricType)) {
      res.status(400).json({ error: `Invalid metric type. Must be one of: ${validMetrics.join(', ')}` });
      return;
    }

    if (typeof value !== 'number' || value < 0) {
      res.status(400).json({ error: 'Value must be a positive number' });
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

      const progressId = uuidv4();
      const result = await client.query(
        `INSERT INTO learning_progress (id, user_id, notebook_id, metric_type, value)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [progressId, userId, notebookId, metricType, value]
      );

      res.status(201).json(result.rows[0]);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to record learning progress', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to record learning progress' });
  }
});

// Get learning progress summary
router.get('/progress/summary', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const { days = 30 } = req.query;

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

      const result = await client.query(
        `SELECT
           metric_type,
           SUM(value) as total,
           COUNT(*) as entries,
           AVG(value) as avg_per_entry
         FROM learning_progress
         WHERE user_id = $1 AND notebook_id = $2 AND recorded_at >= NOW() - INTERVAL '${Number(days)} days'
         GROUP BY metric_type`,
        [userId, notebookId]
      );

      res.json(result.rows);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get learning progress summary', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to get learning progress summary' });
  }
});

export default router;
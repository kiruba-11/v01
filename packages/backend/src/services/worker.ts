import { processStudioJob } from './studioMedia.js';
import { processAudioJob, processVideoJob, processImageJob } from '../routes/media.js';
import { getPool } from '../db/init.js';
import { createLogger } from '../utils/logger.js';
import { getRedisClient, processNextJob, cancelJob, getJob, completeJob, failJob, recoverStuckJobs, renewJobLease } from './jobQueue.js';
import { ocrImage, ocrPdf, processDocumentWithOcr } from './ocr.js';
import { generateEmbedding } from './embeddings.js';
import { createChunks } from './chunking.js';
import { parseDocument } from './documentParser.js';
import { detectLanguage } from './language.js';
import { extractYouTubeVideoId, extractYouTubeSource, extractWebArticle } from './ingestion.js';
import { processVideoDeepRead } from './deepRead.js';
import { processYouTubeVideo, processYouTubeVideoWithRetry } from './youtube.js';
import { v4 as uuidv4 } from 'uuid';
import { promises as fs } from 'fs';
import {
  updateSourceStatus,
  markSourceProcessing,
  markSourceCompleted,
  markSourceFailed,
  cleanupTempFile,
  storeChunksWithEmbeddings,
  indexUploadedSource,
  SourceStatus
} from './sourceLifecycle.js';
import { logSourceTiming } from './sourceTiming.js';
import { processUrlSource, processFileSource } from './urlProcessor.js';

const logger = createLogger('worker');

let workerStarted = false;

export async function startWorker() {
  if (workerStarted) return;
  workerStarted = true;
  logger.info('Starting job worker...');
  getRedisClient();
  const requested = Number(process.env.SOURCE_WORKER_CONCURRENCY ?? 2);
  const concurrency = Number.isInteger(requested) ? Math.max(1, Math.min(4, requested)) : 2;
  const recover = () => recoverStuckJobs().catch(() => logger.warn('Could not recover interrupted jobs'));
  void recover();
  setInterval(recover, 60000).unref();
  for (let slot = 0; slot < concurrency; slot++) void processJobsLoop(slot);
  const studioRequested = Number(process.env.STUDIO_WORKER_CONCURRENCY ?? 1);
  const studioConcurrency = Number.isInteger(studioRequested) ? Math.max(1, Math.min(2, studioRequested)) : 1;
  for (let slot = 0; slot < studioConcurrency; slot++) void processJobsLoop(slot, 'studio');
}

async function processJobsLoop(slot: number, lane: 'source' | 'studio' = 'source') {
  // Stagger idle Redis checks across workers.
  await sleep(slot * 125);
  while (true) {
    try {
      const job = await processNextJob(lane);
      if (!job) {
        await sleep(500);
        continue;
      }
      const heartbeat = setInterval(() => {
        void renewJobLease(job.id).catch(() => logger.warn('Could not renew job lease', { jobId: job.id }));
      }, 30000);
      try {
        await processJob(job);
      } finally {
        clearInterval(heartbeat);
      }
    } catch (error: any) {
      logger.error('Worker error', { error: error.message });
      await sleep(5000);
    }
  }
}

async function processJob(job: any) {
  logger.info('Processing job', { jobId: job.id, type: job.type });

  try {
    switch (job.type) {
      case 'process_source':
        await processSourceJob(job);
        break;
      case 'process_url':
        await processUrlJob(job);
        break;
      case 'ocr_image':
        await processOcrImageJob(job);
        break;
      case 'generate_embeddings':
        await processEmbeddingsJob(job);
        break;
      case 'deep_read':
        await processDeepReadJob(job);
        break;
      case 'process_youtube':
        await processYouTubeJob(job);
        break;
      case 'studio_media': {
        const completed = await processStudioJob(job);
        if (completed === undefined) return;
        if (!completed) {
          if ((await getJob(job.id))?.status !== 'cancelled') await cancelJob(job.id);
          return;
        }
        break;
      }
      case 'generate_audio':
        await processAudioJob(job.data.sourceId);
        break;
      case 'generate_video':
        await processVideoJob(job.data.sourceId);
        break;
      case 'generate_image':
        await processImageJob(job.data.sourceId);
        break;
      default:
        throw new Error(`Unknown job type: ${job.type}`);
    }

    await completeJob(job.id);
    logger.info('Job completed', { jobId: job.id });
  } catch (error: any) {
    const shouldRetry = await failJob(job.id, error.message);
    if (shouldRetry) {
      if (job.type === 'process_source') {
        await updateSourceStatus({
          sourceId: job.data.sourceId,
          extractionStatus: SourceStatus.PROCESSING,
          sourceStatus: 'retrying',
          onlyIfActive: true,
          statusReason: 'Processing attempt failed. Retrying automatically.',
        });
      }
      logger.warn('Job failed, will retry', { jobId: job.id, error: error.message });
    } else {
      logger.error('Job permanently failed', { jobId: job.id, error: error.message });
      // Mark source as failed in PostgreSQL
      await handleJobFailure(job, error);
      if (job.type === 'process_source' && job.data.filePath) {
        await cleanupTempFile(job.data.filePath);
      }
    }
  }
}

async function handleJobFailure(job: any, error: Error): Promise<void> {
  if (['generate_audio', 'generate_video', 'generate_image', 'studio_media'].includes(job.type)) return;
  const sourceId = job.data?.sourceId;
  if (!sourceId) {
    logger.warn('No sourceId in failed job, cannot update PostgreSQL', { jobId: job.id });
    return;
  }

  if (job.type === 'process_source') {
    const result = await getPool().query('SELECT extraction_status FROM sources WHERE id = $1', [sourceId]);
    if (result.rows[0]?.extraction_status === 'completed') return;
  }
  await markSourceFailed(sourceId, error.message);
  logger.info('Source marked as failed in PostgreSQL', { sourceId, jobId: job.id });
}

async function processSourceJob(job: any) {
  const { sourceId, filePath, mimeType, requestedLanguage = 'auto' } = job.data;
  const pool = getPool();
  const source = await pool.query('SELECT extraction_status FROM sources WHERE id = $1 AND deleted_at IS NULL', [sourceId]);
  if (!source.rows.length || source.rows[0].extraction_status === 'completed') {
    await cleanupTempFile(filePath);
    return;
  }

  const startedAt = Date.now();
  if (!job.attempts) logSourceTiming(sourceId, 'queue', Date.parse(job.createdAt), true);
  let success = false;
  try {
    const result = await processFileSource(sourceId, filePath, mimeType, requestedLanguage, async stage => {
      await updateSourceStatus({
        sourceId,
        extractionStatus: SourceStatus.PROCESSING,
        sourceStatus: stage,
        onlyIfActive: true,
        statusReason: {
          extracting: 'Extracting text.',
          preparing: 'Preparing document.',
          chunking: 'Generating passages.',
        }[stage],
      });
    });
    success = await indexUploadedSource(sourceId, result.chunks, result);
    await cleanupTempFile(filePath);
  } finally {
    logSourceTiming(sourceId, 'processing_total', startedAt, success);
    if (success && job.data.uploadStartedAt) {
      logSourceTiming(sourceId, 'upload_to_ready', job.data.uploadStartedAt, true);
    }
  }
}

async function processUrlJob(job: any) {
  const { sourceId, url, requestedLanguage = 'auto', enableDeepRead, enableVisionPass } = job.data;

  const pool = getPool();
  const client = await pool.connect();

  try {
    // Mark source as processing
    await markSourceProcessing(sourceId);

    // Process URL using unified logic
    const config = {
      enableDeepRead: enableDeepRead ?? (process.env.ENABLE_DEEP_READ === 'true'),
      enableVisionPass: enableVisionPass ?? (process.env.ENABLE_VISION_PASS === 'true'),
    };

    const result = await processUrlSource(sourceId, url, requestedLanguage, config);

    // Store chunks with embeddings
    const storedCount = await storeChunksWithEmbeddings(client, sourceId, result.chunks);

    // Update source status to completed
    await markSourceCompleted(sourceId, {
      language: result.language,
      detectedLanguage: result.detectedLanguage,
      sourceStatus: result.sourceStatus,
      statusReason: result.statusReason,
      metadataJson: result.metadataJson,
      fileName: result.title,
      fileType: result.fileType,
      fileSize: result.fileSize,
    });

    logger.info('URL processing completed', {
      sourceId,
      chunkCount: storedCount,
      language: result.language,
      detectedLanguage: result.detectedLanguage,
      sourceStatus: result.sourceStatus
    });
  } finally {
    client.release();
  }
}

async function processYouTubeJob(job: any) {
  const { sourceId, url, requestedLanguage = 'auto', enableDeepRead = false } = job.data;

  const pool = getPool();
  const client = await pool.connect();

  try {
    // Mark source as processing
    await markSourceProcessing(sourceId);

    const videoId = extractYouTubeVideoId(url);
    if (!videoId) {
      throw new Error('Invalid YouTube URL');
    }

    logger.info('Processing YouTube video with enhanced extraction', { sourceId, videoId });

    // Use the new YouTube processing service with fallback strategies
    const youtubeResult = await processYouTubeVideoWithRetry(url, {
      languagePreferences: requestedLanguage === 'auto' ? ['en'] : [requestedLanguage],
      enableWhisperFallback: enableDeepRead,
      whisperModel: process.env.FASTER_WHISPER_MODEL || 'base',
      maxRetries: 3,
    });

    // Detect language from transcript
    const fullText = youtubeResult.transcript.map(s => s.text).join(' ');
    const detected = detectLanguage(fullText);
    const effectiveLanguage = requestedLanguage === 'auto' ? detected.code : requestedLanguage;

    // Build metadata
    const metadata = {
      sourceType: 'youtube',
      url,
      videoId,
      title: youtubeResult.metadata.title,
      channel: youtubeResult.metadata.channel,
      channelId: youtubeResult.metadata.channelId,
      description: youtubeResult.metadata.description,
      duration: youtubeResult.metadata.duration,
      uploadDate: youtubeResult.metadata.uploadDate,
      tags: youtubeResult.metadata.tags,
      chapters: youtubeResult.metadata.chapters,
      thumbnail: youtubeResult.metadata.thumbnail,
      viewCount: youtubeResult.metadata.viewCount,
      likeCount: youtubeResult.metadata.likeCount,
      category: youtubeResult.metadata.category,
      language: youtubeResult.metadata.language,
      isMusicTrack: youtubeResult.metadata.isMusicTrack,
      artist: youtubeResult.metadata.artist,
      album: youtubeResult.metadata.album,
      releaseDate: youtubeResult.metadata.releaseDate,
      processingMethod: youtubeResult.processingMethod,
      warnings: youtubeResult.warnings,
    };

    // Determine source status
    let extractionStatus: SourceStatus = SourceStatus.COMPLETED;
    let sourceStatus = 'completed';
    let statusReason = 'YouTube video processed successfully.';

    if (youtubeResult.processingMethod === 'metadata_only') {
      sourceStatus = 'metadata_only';
      statusReason = 'Only metadata available; transcript could not be extracted.';
    } else if (youtubeResult.metadata.isMusicTrack) {
      sourceStatus = 'music_track';
      statusReason = 'Music track detected; transcript unavailable for music content.';
    }

    // Store chunks with embeddings
    const storedCount = await storeChunksWithEmbeddings(client, sourceId, youtubeResult.chunksWithMetadata);

    // Update source status to completed
    await markSourceCompleted(sourceId, {
      language: effectiveLanguage,
      detectedLanguage: detected.code,
      sourceStatus,
      statusReason,
      metadataJson: JSON.stringify(metadata),
      fileName: youtubeResult.metadata.title,
      fileType: 'video/youtube',
      fileSize: Buffer.byteLength(youtubeResult.fullText, 'utf8'),
    });

    logger.info('YouTube processing completed', {
      sourceId,
      chunkCount: storedCount,
      language: effectiveLanguage,
      detectedLanguage: detected.code,
      sourceStatus,
      processingMethod: youtubeResult.processingMethod,
      transcriptSegments: youtubeResult.transcript.length,
      warnings: youtubeResult.warnings.length,
    });
  } finally {
    client.release();
  }
}

async function processDeepReadJob(job: any) {
  const { sourceId, url, videoId, requestedLanguage = 'auto' } = job.data;

  const pool = getPool();
  const client = await pool.connect();

  try {
    // Mark source as processing
    await markSourceProcessing(sourceId);

    logger.info('Running Deep Read for YouTube video', { sourceId, videoId });

    const deepResult = await processVideoDeepRead(url, videoId);

    const isMusicTrack = deepResult.coverage.isMusicTrack;
    const sourceStatus = isMusicTrack ? 'music_track' : 'deep_read_completed';
    const statusReason = `Deep read completed. Tiers run: [${deepResult.coverage.tiersRun.join(', ')}]. Skipped: [${deepResult.coverage.skippedReasons.join('; ')}].`;

    // Store chunks with embeddings
    const storedCount = await storeChunksWithEmbeddings(client, sourceId, deepResult.chunksWithMetadata);

    // Detect language
    const detected = detectLanguage(deepResult.text);
    const effectiveLanguage = requestedLanguage === 'auto' ? detected.code : requestedLanguage;

    // Update source status
    await markSourceCompleted(sourceId, {
      language: effectiveLanguage,
      detectedLanguage: detected.code,
      sourceStatus,
      statusReason,
      metadataJson: JSON.stringify({
        sourceType: 'youtube_deep_read',
        url,
        videoId,
        author: deepResult.channel,
        ...deepResult.coverage,
        globalSummary: deepResult.globalSummary,
        disclaimer: deepResult.disclaimer,
      }),
      fileName: deepResult.title,
      fileType: 'video/youtube',
      fileSize: Buffer.byteLength(deepResult.text, 'utf8'),
    });

    logger.info('Deep Read processing completed', {
      sourceId,
      chunkCount: storedCount,
      sourceStatus,
      isMusicTrack
    });
  } finally {
    client.release();
  }
}

async function processOcrImageJob(job: any) {
  const { filePath, mimeType, sourceId } = job.data;

  const pool = getPool();
  const client = await pool.connect();

  try {
    if (mimeType.startsWith('image/')) {
      const result = await processDocumentWithOcr('', mimeType, filePath);
      if (result.text) {
        const detected = detectLanguage(result.text);
        const chunks = createChunks(result.text, {
          sourceType: mimeType,
          ...result.metadata,
        }, 1000, 200);

        await storeChunksWithEmbeddings(client, sourceId, chunks);

        await markSourceCompleted(sourceId, {
          language: detected.code,
          detectedLanguage: detected.code,
          sourceStatus: 'completed',
          statusReason: 'OCR processing completed.',
          metadataJson: JSON.stringify(result.metadata || {}),
          fileType: mimeType,
          fileSize: 0,
        });

        logger.info('OCR completed for image', { sourceId, textLength: result.text.length });
      }
    } else if (mimeType === 'application/pdf') {
      const result = await processDocumentWithOcr('', mimeType, filePath);
      if (result.text) {
        const detected = detectLanguage(result.text);
        const chunks = createChunks(result.text, {
          sourceType: 'pdf_ocr',
          ...result.metadata,
        }, 1000, 200);

        await storeChunksWithEmbeddings(client, sourceId, chunks);

        await markSourceCompleted(sourceId, {
          language: detected.code,
          detectedLanguage: detected.code,
          sourceStatus: 'completed',
          statusReason: 'PDF OCR processing completed.',
          metadataJson: JSON.stringify(result.metadata || {}),
          fileType: 'application/pdf',
          fileSize: 0,
        });

        logger.info('OCR completed for PDF', { sourceId, pageCount: result.pages.length });
      }
    }
  } finally {
    client.release();
    await cleanupTempFile(filePath);
  }
}

async function processEmbeddingsJob(job: any) {
  const { sourceId } = job.data;

  const pool = getPool();
  const client = await pool.connect();

  try {
    // Get chunks without embeddings
    const result = await client.query(
      `SELECT id, content FROM source_chunks WHERE source_id = $1 AND embedding IS NULL`,
      [sourceId]
    );

    for (const row of result.rows) {
      const embedding = await generateEmbedding(row.content);
      const vectorString = `[${embedding.join(',')}]`;

      await client.query(
        `UPDATE source_chunks SET embedding = $1::vector WHERE id = $2`,
        [vectorString, row.id]
      );
    }

    logger.info('Embedding generation completed', { sourceId, chunkCount: result.rows.length });
  } finally {
    client.release();
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

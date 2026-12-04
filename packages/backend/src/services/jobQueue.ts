import Redis from 'ioredis';
import { createLogger } from '../utils/logger.js';
import { broadcastJobUpdate, broadcastSourceUpdate } from '../websocket/jobServer.js';
import { v4 as uuidv4 } from 'uuid';

const logger = createLogger('job-queue');

// Redis connection for job queue
let redis: Redis | null = null;

export function getRedisClient(): Redis {
  if (!redis) {
    redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
      maxRetriesPerRequest: 3,
      retryStrategy: times => Math.min(times * 200, 5000),
      reconnectOnError: (err) => {
        const targetErrors = ['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED'];
        return targetErrors.some(e => err.message.includes(e));
      },
    });

    redis.on('error', (err: Error) => {
      logger.error('Redis connection error', { error: err.message });
    });

    redis.on('connect', () => {
      logger.info('Connected to Redis for job queue');
    });

    redis.on('reconnecting', () => {
      logger.info('Reconnecting to Redis...');
    });
  }

  return redis;
}

export interface Job {
  id: string;
  type: string;
  data: any;
  status: 'pending' | 'processing' | 'completed' | 'failed' | 'retrying' | 'cancelled';
  attempts: number;
  maxAttempts: number;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  error?: string;
  progress?: number;
  progressMessage?: string;
  idempotencyKey?: string;
}

export interface JobData {
  sourceId: string;
  notebookId: string;
  userId: string;
  filePath?: string;
  uploadStartedAt?: number;
  mimeType?: string;
  action: string;
  // URL processing fields
  url?: string;
  requestedLanguage?: string;
  videoId?: string;
  enableDeepRead?: boolean;
  enableVisionPass?: boolean;
  // Idempotency
  idempotencyKey?: string;
}

// Queue name
const QUEUE_NAME = 'source_processing';
const STUDIO_QUEUE = 'studio_media_processing';
const PROCESSING_QUEUE = 'source_processing_active';
const DEAD_LETTER_QUEUE = 'dead_letter';

/**
 * Add a job to the processing queue with idempotency support
 */
export async function enqueueJob(
  data: JobData,
  priority: number = 0,
  options: {
    idempotencyKey?: string;
    maxAttempts?: number;
    delay?: number; // delay in seconds
  } = {}
): Promise<string> {
  const client = getRedisClient();

  // Generate or use provided idempotency key
  const idempotencyKey = options.idempotencyKey || data.idempotencyKey ||
    `${data.action}:${data.sourceId}:${data.notebookId}:${data.url || data.filePath || ''}`;

  // Check for existing job with same idempotency key
  const existingJobId = await client.get(`idempotency:${idempotencyKey}`);
  if (existingJobId) {
    const existingJob = await getJob(existingJobId);
    if (existingJob && ['pending', 'processing', 'retrying'].includes(existingJob.status)) {
      logger.info('Job already exists for idempotency key, returning existing job', {
        idempotencyKey,
        jobId: existingJobId
      });
      return existingJobId;
    }
    // If job is completed/failed, we can create a new one
    logger.info('Previous job completed/failed, creating new job for idempotency key', {
      idempotencyKey,
      previousStatus: existingJob?.status
    });
  }

  const jobId = `job:${Date.now()}:${uuidv4()}`;

  const job: Job = {
    id: jobId,
    type: data.action,
    data,
    status: 'pending',
    attempts: 0,
    maxAttempts: options.maxAttempts || 3,
    createdAt: new Date().toISOString(),
    idempotencyKey,
  };

  const score = Date.now() / 10000 + ((options.delay ?? 0) - priority) / 10;
  const queue = data.action === 'studio_media' ? STUDIO_QUEUE : QUEUE_NAME;
  const writes = client.multi()
    .hset(jobId, { ...job, data: JSON.stringify(data) })
    .set(`idempotency:${idempotencyKey}`, jobId, 'EX', 86400 * 7)
    .zadd(queue, score, jobId)
    .sadd(`job_types:${data.action}`, jobId);

  if (data.sourceId) writes.sadd(`source_jobs:${data.sourceId}`, jobId);
  const results = await writes.exec();
  if (!results || results.some(([error]) => error)) throw new Error('Could not persist processing job');

  logger.debug('Job enqueued', { jobId, type: data.action, idempotencyKey });

  // Broadcast job creation via WebSocket
  if (data.notebookId) {
    broadcastJobUpdate(data.notebookId, {
      jobId,
      notebookId: data.notebookId,
      sourceId: data.sourceId,
      type: data.action,
      status: 'pending',
      message: 'Job queued for processing',
      progress: 0,
    });
  }

  return jobId;
}

/**
 * Process the next job from the queue
 */
export async function processNextJob(lane: 'source' | 'studio' = 'source'): Promise<Job | null> {
  const client = getRedisClient();

  // Use Lua script for atomic move from pending to processing
  const luaScript = `
    local jobId = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, 1)
    if #jobId > 0 then
      redis.call('ZREM', KEYS[1], jobId[1])
      redis.call('ZADD', KEYS[2], ARGV[1], jobId[1])
      redis.call('HSET', jobId[1], 'status', 'processing', 'startedAt', ARGV[2])
      return jobId[1]
    end
    return nil
  `;

  const now = new Date().toISOString();
  const timestamp = Date.now() / 10000;

  try {
    const result = await client.eval(luaScript, 2, lane === 'studio' ? STUDIO_QUEUE : QUEUE_NAME, PROCESSING_QUEUE, timestamp, now) as string | null;

    if (!result) {
      return null;
    }

    const jobId = result;

    // Get job details
    const jobData = await client.hgetall(jobId);

    if (!jobData || Object.keys(jobData).length === 0) {
      // Job was removed, try next
      return processNextJob(lane);
    }

    const job: Job = {
      id: jobId,
      type: jobData.type,
      data: JSON.parse(jobData.data || '{}'),
      status: 'processing',
      attempts: parseInt(jobData.attempts || '0', 10),
      maxAttempts: parseInt(jobData.maxAttempts || '3', 10),
      createdAt: jobData.createdAt,
      startedAt: jobData.startedAt,
      idempotencyKey: jobData.idempotencyKey,
    };

    // Broadcast job start via WebSocket
    const notebookId = job.data?.notebookId;
    if (notebookId) {
      broadcastJobUpdate(notebookId, {
        jobId,
        notebookId,
        sourceId: job.data?.sourceId,
        type: job.type,
        status: 'processing',
        message: 'Job started processing',
        startedAt: new Date().toISOString(),
        progress: 0,
      });
    }

    return job;
  } catch (error: any) {
    logger.error('Error processing next job', { error: error.message });
    throw error;
  }
}

/**
 * Update job progress
 */
export async function updateJobProgress(
  jobId: string,
  progress: number,
  message?: string
): Promise<void> {
  const client = getRedisClient();

  await client.hset(jobId, {
    progress: progress.toString(),
    progressMessage: message || '',
    updatedAt: new Date().toISOString(),
  });

  // Broadcast progress update
  const jobData = await client.hgetall(jobId);
  const notebookId = jobData?.data ? JSON.parse(jobData.data).notebookId : null;
  const sourceId = jobData?.data ? JSON.parse(jobData.data).sourceId : null;
  const type = jobData?.type;

  if (notebookId) {
    broadcastJobUpdate(notebookId, {
      jobId,
      notebookId,
      sourceId,
      type: type || 'unknown',
      status: 'processing',
      message: message || 'Processing...',
      progress,
      updatedAt: new Date().toISOString(),
    });
  }
}

/**
 * Mark a job as completed
 */
export async function completeJob(jobId: string): Promise<void> {
  const client = getRedisClient();

  // Get job data before completing
  const jobData = await client.hgetall(jobId);
  const notebookId = jobData?.data ? JSON.parse(jobData.data).notebookId : null;
  const sourceId = jobData?.data ? JSON.parse(jobData.data).sourceId : null;
  const type = jobData?.type;
  const idempotencyKey = jobData?.idempotencyKey;

  const writes = client.multi()
    .zrem(PROCESSING_QUEUE, jobId)
    .hset(jobId, {
      status: 'completed',
      completedAt: new Date().toISOString(),
      progress: '100',
      progressMessage: 'Completed',
    })
    .zadd('completed_jobs', Date.now() / 10000, jobId)
    .expire(jobId, 86400 * 7);
  if (type) writes.srem(`job_types:${type}`, jobId);
  if (idempotencyKey) writes.del(`idempotency:${idempotencyKey}`);
  await writes.exec();

  // Broadcast job completion via WebSocket
  if (notebookId) {
    broadcastJobUpdate(notebookId, {
      jobId,
      notebookId,
      sourceId,
      type: type || 'unknown',
      status: 'completed',
      message: 'Job completed successfully',
      completedAt: new Date().toISOString(),
      progress: 100,
    });
  }
}

/**
 * Mark a job as failed and retry if attempts remain
 */
export async function failJob(jobId: string, error: string): Promise<boolean> {
  const client = getRedisClient();

  const jobData = await client.hgetall(jobId);
  const attempts = parseInt(jobData.attempts || '0', 10);
  const maxAttempts = parseInt(jobData.maxAttempts || '3', 10);
  const notebookId = jobData?.data ? JSON.parse(jobData.data).notebookId : null;
  const sourceId = jobData?.data ? JSON.parse(jobData.data).sourceId : null;
  const type = jobData.type;
  const idempotencyKey = jobData?.idempotencyKey;

  if (attempts + 1 >= maxAttempts) {
    const writes = client.multi()
      .zrem(PROCESSING_QUEUE, jobId)
      .hset(jobId, {
        status: 'failed',
        attempts: attempts + 1,
        completedAt: new Date().toISOString(),
        error,
        progressMessage: `Failed: ${error}`,
      })
      .zadd(DEAD_LETTER_QUEUE, Date.now() / 10000, jobId)
      .hset(`${jobId}:dlq`, {
        error,
        failedAt: new Date().toISOString(),
        attempts: (attempts + 1).toString(),
        jobData: JSON.stringify(jobData),
      });
    if (type) writes.srem(`job_types:${type}`, jobId);
    if (idempotencyKey) writes.del(`idempotency:${idempotencyKey}`);
    await writes.exec();

    // Broadcast job failure via WebSocket
    if (notebookId) {
      broadcastJobUpdate(notebookId, {
        jobId,
        notebookId,
        sourceId,
        type: type || 'unknown',
        status: 'failed',
        message: 'Job failed permanently',
        error,
        completedAt: new Date().toISOString(),
        progress: 0,
      });
    }

    return false;
  }

  const newAttempts = attempts + 1;
  const delaySeconds = Math.min(Math.pow(2, newAttempts - 1) * 5, 300);
  await client.multi()
    .zrem(PROCESSING_QUEUE, jobId)
    .hset(jobId, {
      status: 'retrying',
      attempts: newAttempts.toString(),
      error,
      progressMessage: `Retrying (attempt ${newAttempts + 1}/${maxAttempts}): ${error}`,
    })
    .zadd(type === 'studio_media' ? STUDIO_QUEUE : QUEUE_NAME, (Date.now() + delaySeconds * 1000) / 10000, jobId)
    .exec();

  // Broadcast job retry via WebSocket
  if (notebookId) {
    broadcastJobUpdate(notebookId, {
      jobId,
      notebookId,
      sourceId,
      type: type || 'unknown',
      status: 'retrying',
      message: `Job retrying (attempt ${newAttempts + 1}/${maxAttempts})`,
      error,
      progress: 0,
    });
  }

  return true;
}

/**
 * Get job status
 */
export async function getJob(jobId: string): Promise<Job | null> {
  const client = getRedisClient();

  const jobData = await client.hgetall(jobId);

  if (!jobData || Object.keys(jobData).length === 0) {
    return null;
  }

  return {
    id: jobId,
    type: jobData.type,
    data: JSON.parse(jobData.data || '{}'),
    status: jobData.status as Job['status'],
    attempts: parseInt(jobData.attempts || '0', 10),
    maxAttempts: parseInt(jobData.maxAttempts || '3', 10),
    createdAt: jobData.createdAt,
    startedAt: jobData.startedAt,
    completedAt: jobData.completedAt,
    error: jobData.error,
    progress: jobData.progress ? parseInt(jobData.progress, 10) : undefined,
    progressMessage: jobData.progressMessage,
    idempotencyKey: jobData.idempotencyKey,
  };
}

/**
 * Get all jobs for a specific source
 */
export async function getJobsForSource(sourceId: string): Promise<Job[]> {
  const client = getRedisClient();

  const jobIds = await client.smembers(`source_jobs:${sourceId}`);

  const jobs = await Promise.all(
    jobIds.map(async (jobId: string) => {
      const jobData = await client.hgetall(jobId);
      if (!jobData || Object.keys(jobData).length === 0) return null;

      return {
        id: jobId,
        type: jobData.type,
        data: JSON.parse(jobData.data || '{}'),
        status: jobData.status as Job['status'],
        attempts: parseInt(jobData.attempts || '0', 10),
        maxAttempts: parseInt(jobData.maxAttempts || '3', 10),
        createdAt: jobData.createdAt,
        startedAt: jobData.startedAt,
        completedAt: jobData.completedAt,
        error: jobData.error,
        progress: jobData.progress ? parseInt(jobData.progress, 10) : undefined,
        progressMessage: jobData.progressMessage,
        idempotencyKey: jobData.idempotencyKey,
      };
    })
  );

  return jobs.filter(Boolean) as Job[];
}

/**
 * Cancel a job (mark as cancelled)
 */
export async function cancelJob(jobId: string): Promise<void> {
  const client = getRedisClient();

  // Remove from queue if still pending
  await client.zrem(QUEUE_NAME, jobId);
  await client.zrem(STUDIO_QUEUE, jobId);
  await client.zrem(PROCESSING_QUEUE, jobId);

  // Mark as cancelled
  await client.hset(jobId, {
    status: 'cancelled',
    completedAt: new Date().toISOString(),
    error: 'Job cancelled by user',
  });

  // Add to cancelled set for cleanup tracking
  await client.sadd('cancelled_jobs', jobId);

  // Broadcast cancellation
  const jobData = await client.hgetall(jobId);
  const notebookId = jobData?.data ? JSON.parse(jobData.data).notebookId : null;
  const sourceId = jobData?.data ? JSON.parse(jobData.data).sourceId : null;
  const type = jobData?.type;

  if (notebookId) {
    broadcastJobUpdate(notebookId, {
      jobId,
      notebookId,
      sourceId,
      type: type || 'unknown',
      status: 'cancelled',
      message: 'Job cancelled',
      completedAt: new Date().toISOString(),
      progress: 0,
    });
  }
}

export async function renewJobLease(jobId: string): Promise<void> {
  await getRedisClient().zadd(PROCESSING_QUEUE, 'XX', Date.now() / 10000, jobId);
}

/** Requeue expired active jobs, including jobs left by an interrupted worker. */
export async function recoverStuckJobs(maxAgeMinutes: number = 2): Promise<number> {
  const now = Date.now();
  const recovered = await getRedisClient().eval(`
    local jobs = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, 100)
    local recovered = 0
    for _, id in ipairs(jobs) do
      redis.call('ZREM', KEYS[1], id)
      if redis.call('HGET', id, 'status') == 'processing' then
        redis.call('HSET', id, 'status', 'pending')
        local queue = redis.call('HGET', id, 'type') == 'studio_media' and KEYS[3] or KEYS[2]
        redis.call('ZADD', queue, ARGV[2], id)
        recovered = recovered + 1
      end
    end
    return recovered
  `, 3, PROCESSING_QUEUE, QUEUE_NAME, STUDIO_QUEUE, (now - maxAgeMinutes * 60000) / 10000, now / 10000) as number;
  if (recovered) logger.info('Recovered interrupted jobs', { recovered });
  return recovered;
}

/**
 * Get queue statistics
 */
export async function getQueueStats(): Promise<{
  pending: number;
  processing: number;
  completed: number;
  failed: number;
  deadLetter: number;
}> {
  const client = getRedisClient();

  const [pending, processing, completed, deadLetter] = await Promise.all([
    client.zcard(QUEUE_NAME),
    client.zcard(PROCESSING_QUEUE),
    client.zcard('completed_jobs'),
    client.zcard(DEAD_LETTER_QUEUE),
  ]);

  // Count failed jobs
  const failedJobIds = await client.smembers('cancelled_jobs');
  const failedCount = failedJobIds.length;

  return {
    pending,
    processing,
    completed,
    failed: failedCount,
    deadLetter,
  };
}

/**
 * Clean up old completed jobs
 */
export async function cleanupOldJobs(maxAgeDays: number = 7): Promise<number> {
  const client = getRedisClient();
  const cutoffTime = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  const cutoffScore = cutoffTime / 10000;

  // Get old completed jobs
  const oldJobIds = await client.zrangebyscore('completed_jobs', 0, cutoffScore);

  let cleaned = 0;
  for (const jobId of oldJobIds) {
    await client.del(jobId);
    await client.zrem('completed_jobs', jobId);
    cleaned++;
  }

  // Clean up old dead letter jobs
  const oldDlqIds = await client.zrangebyscore(DEAD_LETTER_QUEUE, 0, cutoffScore);
  for (const jobId of oldDlqIds) {
    await client.del(jobId);
    await client.del(`${jobId}:dlq`);
    await client.zrem(DEAD_LETTER_QUEUE, jobId);
  }

  if (cleaned > 0) {
    logger.info(`Cleaned up ${cleaned} old jobs`);
  }

  return cleaned;
}

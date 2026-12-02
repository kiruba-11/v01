import { statfsSync } from 'node:fs';
import { homedir } from 'node:os';
import { getRedisClient } from '../services/jobQueue.js';
import { Router, Request, Response } from 'express';
import { getPool } from '../db/init.js';
import { createLogger } from '../utils/logger.js';
import { resolveAIConfig, validateAIConfig, getAIProviderConfig } from '../services/ai/config.js';
import { supportsVision, getVisionModel } from '../services/ai/aiClient.js';

const router = Router();
const logger = createLogger('health');

// Simple disk space check (using os module)
function getDiskUsage(): { total: number; used: number; free: number; percent: number } {
  try {
    const stats = statfsSync(homedir());
    const total = stats.blocks * stats.bsize;
    const used = (stats.blocks - stats.bfree) * stats.bsize;
    const free = stats.bavail * stats.bsize;
    return { total, used, free, percent: total ? (used / total) * 100 : 0 };
  } catch (error) {
    logger.warn('Failed to get disk usage', { error });
    return { total: 0, used: 0, free: 0, percent: 0 };
  }
}

// Basic liveness probe - for Kubernetes
router.get('/live', (req: Request, res: Response) => {
  res.setHeader('X-API-Version', 'v1');
  res.json({
    status: 'alive',
    timestamp: new Date().toISOString(),
    version: 'v1'
  });
});

// Readiness probe - for Kubernetes
router.get('/ready', async (req: Request, res: Response) => {
  try {
    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query('SELECT NOW()');
      res.setHeader('X-API-Version', 'v1');
      res.json({
        ready: true,
        status: 'ready',
        database: 'connected',
        timestamp: new Date().toISOString()
      });
    } finally {
      client.release();
    }
  } catch (error) {
    logger.error('Readiness check failed', { error });
    res.setHeader('X-API-Version', 'v1');
    res.status(503).json({
      ready: false,
      status: 'unhealthy',
      error: 'Database connection failed',
      timestamp: new Date().toISOString()
    });
  }
});

// AI Provider status
router.get('/ai', (req: Request, res: Response) => {
  try {
    const config = resolveAIConfig('chat');
    const validity = validateAIConfig('chat');

    if (!validity.valid) {
      res.setHeader('X-API-Version', 'v1');
      res.status(503).json({
        providerName: config.provider,
        model: config.model,
        baseUrl: config.baseUrl,
        activeLabel: `${config.provider} (${config.model})`,
        status: 'unhealthy',
        error: validity.error,
      });
      return;
    }

    let activeLabel = `${config.provider} Active`;
    if (config.model && !config.model.includes('auto')) {
      activeLabel = `${config.provider} (${config.model})`;
    }
    res.setHeader('X-API-Version', 'v1');
    res.json({
      providerName: config.provider,
      model: config.model,
      baseUrl: config.baseUrl,
      activeLabel,
      status: 'healthy',
    });
  } catch (error) {
    res.setHeader('X-API-Version', 'v1');
    res.status(500).json({ error: 'Failed to retrieve AI provider status' });
  }
});

// Embedding Provider status
router.get('/embedding', (req: Request, res: Response) => {
  try {
    const config = resolveAIConfig('embedding');
    const validity = validateAIConfig('embedding');

    if (!validity.valid) {
      res.setHeader('X-API-Version', 'v1');
      res.status(503).json({
        providerName: config.provider,
        model: config.model,
        baseUrl: config.baseUrl,
        status: 'unhealthy',
        error: validity.error,
      });
      return;
    }

    res.setHeader('X-API-Version', 'v1');
    res.json({
      providerName: config.provider,
      model: config.model,
      baseUrl: config.baseUrl,
      status: 'healthy',
    });
  } catch (error) {
    res.setHeader('X-API-Version', 'v1');
    res.status(500).json({ error: 'Failed to retrieve embedding provider status' });
  }
});

// Vision Provider status
router.get('/vision', (req: Request, res: Response) => {
  try {
    const visionSupported = supportsVision();
    const visionModel = getVisionModel();
    const visionConfig = resolveAIConfig('vision');

    res.setHeader('X-API-Version', 'v1');
    res.json({
      supported: visionSupported,
      provider: visionConfig.provider,
      model: visionModel,
      baseUrl: visionConfig.baseUrl,
      status: visionSupported ? 'healthy' : 'unavailable',
    });
  } catch (error: any) {
    res.setHeader('X-API-Version', 'v1');
    res.status(500).json({ error: 'Failed to retrieve vision provider status', details: error.message });
  }
});

// Detailed health check
router.get('/detailed', async (req: Request, res: Response) => {
  const healthStatus: any = {
    status: 'healthy',
    timestamp: new Date().toISOString(),
    version: 'v1',
    checks: {},
  };

  // Database check
  try {
    const pool = getPool();
    const client = await pool.connect();
    try {
      const result = await client.query('SELECT NOW()');
      healthStatus.checks.database = {
        status: 'healthy',
        connection: 'connected',
        latencyMs: 0, // Could add timing
      };
    } finally {
      client.release();
    }
  } catch (error: any) {
    healthStatus.checks.database = {
      status: 'unhealthy',
      error: error.message,
    };
    healthStatus.status = 'degraded';
  }

  // Redis check (if available)
  try {
    const redisClient = getRedisClient();

    const start = Date.now();
    await redisClient.ping();
    const latency = Date.now() - start;

    healthStatus.checks.redis = {
      status: 'healthy',
      connection: 'connected',
      latencyMs: latency,
    };
  } catch (error: any) {
    healthStatus.checks.redis = {
      status: 'unhealthy',
      error: error.message,
      note: 'Redis not configured or unavailable, using fallback',
    };
    // Redis is optional, don't mark entire service as unhealthy
  }

  // AI Provider check
  try {
    const config = resolveAIConfig('chat');
    const validity = validateAIConfig('chat');
    const providerInfo = getAIProviderConfig('chat');

    if (validity.valid) {
      healthStatus.checks.ai = {
        status: 'healthy',
        provider: config.provider,
        providerName: providerInfo.providerName,
        model: config.model,
        baseUrl: config.baseUrl,
      };
    } else {
      healthStatus.checks.ai = {
        status: 'unhealthy',
        provider: config.provider,
        error: validity.error,
      };
      healthStatus.status = 'degraded';
    }
  } catch (error: any) {
    healthStatus.checks.ai = {
      status: 'unhealthy',
      error: error.message,
    };
    healthStatus.status = 'degraded';
  }

  // Embedding Provider check
  try {
    const embedConfig = resolveAIConfig('embedding');
    const embedValidity = validateAIConfig('embedding');
    const embedInfo = getAIProviderConfig('embedding');

    if (embedValidity.valid) {
      healthStatus.checks.embedding = {
        status: 'healthy',
        provider: embedConfig.provider,
        providerName: embedInfo.providerName,
        model: embedConfig.model,
        baseUrl: embedConfig.baseUrl,
      };
    } else {
      healthStatus.checks.embedding = {
        status: 'unhealthy',
        provider: embedConfig.provider,
        error: embedValidity.error,
      };
      healthStatus.status = 'degraded';
    }
  } catch (error: any) {
    healthStatus.checks.embedding = {
      status: 'unhealthy',
      error: error.message,
    };
  }

  // Vision Provider check
  try {
    const visionConfig = resolveAIConfig('vision');
    const visionSupported = supportsVision();
    const visionModel = getVisionModel();

    healthStatus.checks.vision = {
      status: visionSupported ? 'healthy' : 'unavailable',
      provider: visionConfig.provider,
      model: visionModel,
      baseUrl: visionConfig.baseUrl,
      supported: visionSupported,
    };
  } catch (error: any) {
    healthStatus.checks.vision = {
      status: 'unavailable',
      error: error.message,
    };
  }

  // Disk space check
  try {
    const disk = getDiskUsage();
    healthStatus.checks.disk = {
      status: disk.percent < 90 ? 'healthy' : (disk.percent < 95 ? 'warning' : 'critical'),
      totalGb: Math.round(disk.total / (1024 * 1024 * 1024)),
      usedGb: Math.round(disk.used / (1024 * 1024 * 1024)),
      freeGb: Math.round(disk.free / (1024 * 1024 * 1024)),
      percentUsed: disk.percent,
    };
  } catch (error: any) {
    healthStatus.checks.disk = {
      status: 'unknown',
      error: error.message,
    };
  }

  // Node.js and environment info
  healthStatus.environment = {
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    uptimeSeconds: Math.floor(process.uptime()),
    memoryUsage: process.memoryUsage(),
    pid: process.pid,
  };

  // API version info
  healthStatus.api = {
    version: 'v1',
    basePath: '/api/v1',
    legacySupport: true,
  };

  // Set overall status
  if (healthStatus.checks.ai?.status === 'unhealthy' || healthStatus.checks.database?.status === 'unhealthy') {
    healthStatus.status = 'unhealthy';
    res.setHeader('X-API-Version', 'v1');
    res.status(503).json(healthStatus);
    return;
  }

  if (healthStatus.checks.ai?.status === 'degraded' ||
      healthStatus.checks.embedding?.status === 'degraded' ||
      healthStatus.checks.database?.status === 'degraded' ||
      healthStatus.checks.disk?.status === 'warning' ||
      healthStatus.status === 'degraded') {
    healthStatus.status = 'degraded';
  }

  if (healthStatus.checks.disk?.status === 'critical') {
    healthStatus.status = 'unhealthy';
  }

  res.setHeader('X-API-Version', 'v1');
  res.json(healthStatus);
});

// Metrics endpoint for Prometheus/observability
router.get('/metrics', async (req: Request, res: Response) => {
  try {
    const pool = getPool();
    const client = await pool.connect();
    try {
      // Get basic stats
      const dbStats = await client.query(`
        SELECT
          (SELECT count(*) FROM notebooks) as notebook_count,
          (SELECT count(*) FROM sources) as source_count,
          (SELECT count(*) FROM conversations) as conversation_count,
          (SELECT count(*) FROM messages) as message_count
      `);

      const memUsage = process.memoryUsage();

      res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
      res.setHeader('X-API-Version', 'v1');

      const metrics = [
        `# HELP sourcepilot_notebooks_total Total number of notebooks`,
        `# TYPE sourcepilot_notebooks_total gauge`,
        `sourcepilot_notebooks_total ${dbStats.rows[0]?.notebook_count || 0}`,
        `# HELP sourcepilot_sources_total Total number of sources`,
        `# TYPE sourcepilot_sources_total gauge`,
        `sourcepilot_sources_total ${dbStats.rows[0]?.source_count || 0}`,
        `# HELP sourcepilot_conversations_total Total number of conversations`,
        `# TYPE sourcepilot_conversations_total gauge`,
        `sourcepilot_conversations_total ${dbStats.rows[0]?.conversation_count || 0}`,
        `# HELP sourcepilot_messages_total Total number of messages`,
        `# TYPE sourcepilot_messages_total gauge`,
        `sourcepilot_messages_total ${dbStats.rows[0]?.message_count || 0}`,
        `# HELP sourcepilot_memory_heap_used_bytes Heap memory used in bytes`,
        `# TYPE sourcepilot_memory_heap_used_bytes gauge`,
        `sourcepilot_memory_heap_used_bytes ${memUsage.heapUsed}`,
        `# HELP sourcepilot_memory_heap_total_bytes Heap memory total in bytes`,
        `# TYPE sourcepilot_memory_heap_total_bytes gauge`,
        `sourcepilot_memory_heap_total_bytes ${memUsage.heapTotal}`,
        `# HELP sourcepilot_uptime_seconds Process uptime in seconds`,
        `# TYPE sourcepilot_uptime_seconds gauge`,
        `sourcepilot_uptime_seconds ${Math.floor(process.uptime())}`,
        `# HELP sourcepilot_nodejs_version Node.js version`,
        `# TYPE sourcepilot_nodejs_version gauge`,
        `sourcepilot_nodejs_version{version="${process.version}"} 1`,
      ].join('\n');

      res.send(metrics);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Metrics endpoint failed', { error: error.message });
    res.status(500).send('# Failed to generate metrics\n');
  }
});

export default router;
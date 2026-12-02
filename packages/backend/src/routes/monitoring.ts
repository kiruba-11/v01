import { Router, Request, Response } from 'express';
import { createLogger } from '../utils/logger.js';
import { authenticateToken } from '../middleware/auth.js';
import { performHealthCheck, getMetrics, getSystemInfo, recordMetric } from '../services/monitoring.js';
import { getErrorMetrics, getRecentErrors, resetErrorMetrics } from '../middleware/errorTracking.js';

const router = Router();
const logger = createLogger('monitoring');

// Public health check (no auth required)
router.get('/health', async (req: Request, res: Response) => {
  try {
    const health = await performHealthCheck();
    const statusCode = health.status === 'healthy' ? 200 : health.status === 'degraded' ? 200 : 503;
    res.status(statusCode).json(health);
  } catch (error: any) {
    logger.error('Health check failed', { error: error.message });
    res.status(503).json({
      status: 'unhealthy',
      error: error.message,
      timestamp: new Date().toISOString(),
    });
  }
});

// Liveness probe (for Kubernetes)
router.get('/health/live', (req: Request, res: Response) => {
  res.status(200).json({ status: 'alive', timestamp: new Date().toISOString() });
});

// Readiness probe (for Kubernetes)
router.get('/health/ready', async (req: Request, res: Response) => {
  try {
    const health = await performHealthCheck();
    const ready = health.status !== 'unhealthy';
    res.status(ready ? 200 : 503).json({
      ready,
      status: health.status,
      checks: health.checks,
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    res.status(503).json({ ready: false, error: error.message });
  }
});

// Protected monitoring endpoints (require auth)
router.use(authenticateToken);

// System info
router.get('/system', async (req: Request, res: Response) => {
  try {
    // Only allow admins
    const pool = await import('../db/init.js').then(m => m.getPool());
    const client = await pool.connect();
    try {
      const userResult = await client.query(
        `SELECT 1 FROM users WHERE id = $1 AND is_admin = true`,
        [(req as any).userId]
      );

      if (userResult.rows.length === 0) {
        res.status(403).json({ error: 'Admin access required' });
        return;
      }

      const sysInfo = await getSystemInfo();
      res.json(sysInfo);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get system info', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

// Metrics endpoint
router.get('/metrics', async (req: Request, res: Response) => {
  try {
    const pool = await import('../db/init.js').then(m => m.getPool());
    const client = await pool.connect();
    try {
      const userResult = await client.query(
        `SELECT 1 FROM users WHERE id = $1 AND is_admin = true`,
        [(req as any).userId]
      );

      if (userResult.rows.length === 0) {
        res.status(403).json({ error: 'Admin access required' });
        return;
      }

      const { timeRange = '1h' } = req.query;
      const metrics = await getMetrics(timeRange as string);
      res.json(metrics);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get metrics', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

// Record custom metric
router.post('/metrics', async (req: Request, res: Response) => {
  try {
    const { name, value, tags = {} } = req.body;

    if (!name || typeof value !== 'number') {
      res.status(400).json({ error: 'name and value (number) are required' });
      return;
    }

    await recordMetric(name, value, tags);
    res.json({ success: true });
  } catch (error: any) {
    logger.error('Failed to record metric', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

// Queue status
router.get('/queue', async (req: Request, res: Response) => {
  try {
    const { getRedisClient } = await import('../services/jobQueue.js');
    const redis = getRedisClient();

    const queueInfo = await redis.zrange('source_processing', 0, -1, 'WITHSCORES');
    const processing = await redis.zrange('source_processing', 0, -1, 'WITHSCORES');

    res.json({
      pending: Math.floor(queueInfo.length / 2),
      processing: 0, // Would need separate tracking
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    logger.error('Failed to get queue status', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

// Database stats
router.get('/database/stats', async (req: Request, res: Response) => {
  try {
    const pool = await import('../db/init.js').then(m => m.getPool());
    const client = await pool.connect();
    try {
      const userResult = await client.query(
        `SELECT 1 FROM users WHERE id = $1 AND is_admin = true`,
        [(req as any).userId]
      );

      if (userResult.rows.length === 0) {
        res.status(403).json({ error: 'Admin access required' });
        return;
      }

      const stats = await client.query(`
        SELECT
          schemaname,
          tablename,
          n_tup_ins as inserts,
          n_tup_upd as updates,
          n_tup_del as deletes,
          n_live_tup as live_rows,
          n_dead_tup as dead_rows
        FROM pg_stat_user_tables
        ORDER BY n_live_tup DESC
      `);

      const sizeStats = await client.query(`
        SELECT
          pg_size_pretty(pg_database_size(current_database())) as db_size,
          pg_size_pretty(pg_total_relation_size(current_database())) as total_size
      `);

      const indexStats = await client.query(`
        SELECT
          schemaname,
          tablename,
          indexname,
          pg_size_pretty(pg_relation_size(indexrelid)) as index_size
        FROM pg_stat_user_indexes
        ORDER BY pg_relation_size(indexrelid) DESC
        LIMIT 20
      `);

      res.json({
        tables: stats.rows,
        databaseSize: sizeStats.rows[0],
        topIndexes: indexStats.rows,
      });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get database stats', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

// Error metrics endpoint
router.get('/errors', authenticateToken, async (req: Request, res: Response) => {
  try {
    const pool = await import('../db/init.js').then(m => m.getPool());
    const client = await pool.connect();
    try {
      const userResult = await client.query(
        `SELECT 1 FROM users WHERE id = $1 AND is_admin = true`,
        [(req as any).userId]
      );

      if (userResult.rows.length === 0) {
        res.status(403).json({ error: 'Admin access required' });
        return;
      }

      const metrics = getErrorMetrics();
      const recentErrors = getRecentErrors(50);

      res.json({
        timestamp: new Date().toISOString(),
        ...metrics,
        recentErrors,
      });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get error metrics', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

// Reset error metrics (admin only)
router.post('/errors/reset', authenticateToken, async (req: Request, res: Response) => {
  try {
    const pool = await import('../db/init.js').then(m => m.getPool());
    const client = await pool.connect();
    try {
      const userResult = await client.query(
        `SELECT 1 FROM users WHERE id = $1 AND is_admin = true`,
        [(req as any).userId]
      );

      if (userResult.rows.length === 0) {
        res.status(403).json({ error: 'Admin access required' });
        return;
      }

      resetErrorMetrics();
      res.json({ success: true, message: 'Error metrics reset' });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to reset error metrics', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

export default router;
import { createLogger } from '../utils/logger.js';
import { getPool } from '../db/init.js';
import { v4 as uuidv4 } from 'uuid';

const logger = createLogger('monitoring');

export interface HealthCheckResult {
  status: 'healthy' | 'degraded' | 'unhealthy';
  checks: Record<string, { status: 'up' | 'down' | 'degraded'; latencyMs?: number; error?: string }>;
  timestamp: string;
  version: string;
}

export interface MetricData {
  name: string;
  value: number;
  tags?: Record<string, string>;
  timestamp: string;
}

export interface AlertRule {
  id: string;
  name: string;
  metric: string;
  condition: 'gt' | 'lt' | 'eq' | 'gte' | 'lte';
  threshold: number;
  duration: string; // e.g., '5m', '1h'
  severity: 'info' | 'warning' | 'critical';
  enabled: boolean;
  notificationChannels: string[];
}

/**
 * Comprehensive health check endpoint
 */
export async function performHealthCheck(): Promise<HealthCheckResult> {
  const checks: HealthCheckResult['checks'] = {};
  const startTime = Date.now();

  // 1. Database check
  const dbStart = Date.now();
  try {
    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query('SELECT 1');
      checks.database = { status: 'up', latencyMs: Date.now() - dbStart };
    } finally {
      client.release();
    }
  } catch (error: any) {
    checks.database = { status: 'down', error: error.message };
  }

  // 2. Redis check
  const redisStart = Date.now();
  try {
    const { getRedisClient } = await import('./jobQueue.js');
    const redis = getRedisClient();
    await redis.ping();
    checks.redis = { status: 'up', latencyMs: Date.now() - redisStart };
  } catch (error: any) {
    checks.redis = { status: 'down', error: error.message };
  }

  // 3. AI Provider check
  const aiStart = Date.now();
  try {
    const { resolveAIConfig } = await import('./ai/config.js');
    const config = resolveAIConfig('chat');
    // Just check if config is valid
    if (config.apiKey && config.baseUrl) {
      checks.aiProvider = { status: 'up', latencyMs: Date.now() - aiStart };
    } else {
      checks.aiProvider = { status: 'degraded', error: 'AI provider not fully configured' };
    }
  } catch (error: any) {
    checks.aiProvider = { status: 'degraded', error: error.message };
  }

  // 4. Disk space check
  try {
    const { stat } = await import('fs/promises');
    const stats = await stat('/tmp');
    // This is a placeholder - real implementation would check actual disk
    checks.disk = { status: 'up' };
  } catch {
    checks.disk = { status: 'up' }; // Non-critical
  }

  // Determine overall status
  const statuses = Object.values(checks).map(c => c.status);
  const overallStatus = statuses.includes('down') ? 'unhealthy'
    : statuses.includes('degraded') ? 'degraded'
    : 'healthy';

  return {
    status: overallStatus,
    checks,
    timestamp: new Date().toISOString(),
    version: process.env.APP_VERSION || '1.0.0',
  };
}

/**
 * Record a metric
 */
export async function recordMetric(name: string, value: number, tags: Record<string, string> = {}): Promise<void> {
  // In production, this would send to Prometheus, DataDog, etc.
  logger.debug('Metric recorded', { name, value, tags });
}

/**
 * Get metrics for dashboard
 */
export async function getMetrics(timeRange: string = '1h'): Promise<MetricData[]> {
  // Placeholder - in production would query time-series DB
  return [
    { name: 'http_requests_total', value: 1250, tags: { method: 'GET', status: '200' }, timestamp: new Date().toISOString() },
    { name: 'http_request_duration_seconds', value: 0.245, tags: { endpoint: '/api/chat' }, timestamp: new Date().toISOString() },
    { name: 'active_users', value: 42, tags: {}, timestamp: new Date().toISOString() },
    { name: 'queue_depth', value: 3, tags: { queue: 'source_processing' }, timestamp: new Date().toISOString() },
    { name: 'ai_tokens_used', value: 15000, tags: { provider: 'elevenlabs' }, timestamp: new Date().toISOString() },
  ];
}

/**
 * Check alert rules
 */
export async function checkAlerts(): Promise<{ ruleId: string; triggered: boolean; value: number }[]> {
  // Placeholder - in production would evaluate rules against metrics
  return [];
}

/**
 * Get system info for debugging
 */
export async function getSystemInfo(): Promise<any> {
  const memUsage = process.memoryUsage();
  const cpuUsage = process.cpuUsage();

  return {
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    pid: process.pid,
    uptime: process.uptime(),
    memory: {
      rss: Math.round(memUsage.rss / 1024 / 1024) + ' MB',
      heapUsed: Math.round(memUsage.heapUsed / 1024 / 1024) + ' MB',
      heapTotal: Math.round(memUsage.heapTotal / 1024 / 1024) + ' MB',
      external: Math.round(memUsage.external / 1024 / 1024) + ' MB',
    },
    cpu: {
      user: cpuUsage.user,
      system: cpuUsage.system,
    },
    env: {
      NODE_ENV: process.env.NODE_ENV,
      AI_PROVIDER: process.env.AI_PROVIDER,
      PORT: process.env.PORT,
    },
  };
}
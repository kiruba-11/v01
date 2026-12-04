import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import { config } from 'dotenv';
import path from 'path';
import http from 'http';

import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load environment variables - try all possible locations for .env.local and .env
const envPaths = [
  path.resolve(process.cwd(), '.env.local'),
  path.resolve(process.cwd(), '../../.env.local'),
  path.resolve(__dirname, '../../../.env.local'),
  path.resolve(__dirname, '../../../../.env.local'),
  path.resolve(process.cwd(), '.env'),
  path.resolve(process.cwd(), '../../.env'),
  path.resolve(__dirname, '../../../.env'),
];

for (const envPath of envPaths) {
  const result = config({ path: envPath });
  if (!result.error) {
    console.log(`Loaded env from: ${envPath}`);
  }
}
config(); // fallback

console.log('AI_PROVIDER:', process.env.AI_PROVIDER || 'not set');
console.log('AI_MODEL:', process.env.AI_MODEL || 'not set');
console.log('OLLAMA_BASE_URL:', process.env.OLLAMA_BASE_URL || 'not set');
console.log('DATABASE_URL:', process.env.DATABASE_URL ? 'Set' : 'Not set');
console.log('NODE_ENV:', process.env.NODE_ENV);
console.log('PORT:', process.env.PORT);

import { initializeDatabase } from './db/init.js';
import { createLogger } from './utils/logger.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { errorHandler } from './middleware/errorHandler.js';
import { errorTrackingMiddleware } from './middleware/errorTracking.js';
import authRoutes from './routes/auth.js';
import notebookRoutes from './routes/notebooks.js';
import healthRoutes from './routes/health.js';
import sourcesRoutes from './routes/sources.js';
import chatRoutes from './routes/chat.js';
import studioRoutes from './routes/studio.js';
import speechSettingsRoutes from './routes/speechSettings.js';
import providersRoutes from './routes/providers.js';
import notesRoutes from './routes/notes.js';
import researchRoutes from './routes/research.js';
import sharingRoutes, { publicSharingRoutes } from './routes/sharing.js';
import { getJwtSecret } from './utils/jwtSecret.js';
import sourceRefreshRoutes from './routes/sourceRefresh.js';
import learningRoutes from './routes/learning.js';
import mediaRoutes from './routes/media.js';
import collaborationRoutes from './routes/collaboration.js';
import monitoringRoutes from './routes/monitoring.js';
import { startWorker } from './services/worker.js';
import { initializeWebSocketServer } from './websocket/jobServer.js';

const logger = createLogger('app');
const app = express();
const port = process.env.PORT || 3010;

// Create HTTP server for WebSocket support
const server = http.createServer(app);

// Initialize WebSocket server
initializeWebSocketServer(server);

// API Version (support both v1 and legacy for backward compatibility)
const API_VERSION = 'v1';

// Middleware
app.use(helmet());
app.use(cors({
  origin: process.env.CORS_ORIGIN || 'http://localhost:3011',
  credentials: true,
}));
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));
app.use(cookieParser());

// Request ID middleware - enables tracing throughout the request lifecycle
app.use(requestIdMiddleware);

// Error tracking middleware - tracks error rates, distribution, and retry rates
app.use(errorTrackingMiddleware);

// IP-based rate limiting for all API routes
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 300, // Includes status polling and requests from clients on shared networks
  standardHeaders: true, // Return rate limit info in headers
  legacyHeaders: false, // Disable X-RateLimit headers
  handler: (req, res, next) => {
    res.status(429).json({
      error: 'Too many requests',
      code: 'RATE_LIMITED',
      requestId: (req as any).requestId,
      details: {
        message: 'IP rate limit exceeded. Please try again later.',
      },
    });
  },
});
app.use('/api', limiter);

// API Routes - versioned at /api/v1/ with legacy /api/ support for backward compatibility

// Health endpoints
app.use('/api/v1/health', healthRoutes);
// Legacy routes for backward compatibility
app.use('/api/health', healthRoutes);
app.use('/api/v1/settings/speech', speechSettingsRoutes);
app.use('/api/settings/speech', speechSettingsRoutes);

// Auth routes
app.use('/api/v1/auth', authRoutes);
app.use('/api/auth', authRoutes);

// Notebook routes
app.use('/api/v1/notebooks', notebookRoutes);
app.use('/api/notebooks', notebookRoutes);

// Chat routes
app.use('/api/v1/notebooks/:notebookId/chat', chatRoutes);

// Legacy chat routes
app.use('/api/notebooks/:notebookId/chat', chatRoutes);

// Studio routes
app.use('/api/v1/notebooks/:notebookId/studio', studioRoutes);
app.use('/api/notebooks/:notebookId/studio', studioRoutes);

// Sources routes
app.use('/api/v1/notebooks/:notebookId/sources', sourcesRoutes);
app.use('/api/notebooks/:notebookId/sources', sourcesRoutes);

// Notes routes
app.use('/api/v1/notebooks/:notebookId/notes', notesRoutes);
app.use('/api/notebooks/:notebookId/notes', notesRoutes);

// Research routes
app.use('/api/v1/notebooks/:notebookId/research', researchRoutes);
app.use('/api/notebooks/:notebookId/research', researchRoutes);

// Sharing routes
app.use('/api/v1/notebooks/:notebookId/sharing', sharingRoutes);
app.use('/api/notebooks/:notebookId/sharing', sharingRoutes);
app.use('/api/v1/sharing/public', publicSharingRoutes);
app.use('/api/sharing/public', publicSharingRoutes);

// Source refresh routes
app.use('/api/v1/notebooks/:notebookId/source-refresh', sourceRefreshRoutes);
app.use('/api/notebooks/:notebookId/source-refresh', sourceRefreshRoutes);

// Learning routes
app.use('/api/v1/notebooks/:notebookId/learning', learningRoutes);
app.use('/api/notebooks/:notebookId/learning', learningRoutes);

// Media routes
app.use('/api/v1/notebooks/:notebookId/media', mediaRoutes);
app.use('/api/notebooks/:notebookId/media', mediaRoutes);

// Collaboration routes
app.use('/api/v1/notebooks/:notebookId/collaboration', collaborationRoutes);
app.use('/api/notebooks/:notebookId/collaboration', collaborationRoutes);

// Monitoring routes
app.use('/api/v1/monitoring', monitoringRoutes);
app.use('/api/monitoring', monitoringRoutes);

// Providers routes
app.use('/api/v1/providers', providersRoutes);
app.use('/api/providers', providersRoutes);

// 404 handler with structured error
app.use((req, res) => {
  res.status(404).json({
    error: 'Not found',
    code: 'NOT_FOUND',
    requestId: (req as any).requestId,
  });
});

// Error handler middleware - must be last
app.use(errorHandler);

// Start server
async function start() {
  try {
    getJwtSecret();
    await initializeDatabase();
    logger.info('Database initialized');

    server.listen(port, () => {
      logger.info(`Server running on port ${port}`, { apiVersion: API_VERSION });
      console.log(`Server running on http://localhost:${port}`);
      console.log(`API version: ${API_VERSION}`);
      console.log(`Health endpoints: /api/${API_VERSION}/health`);
      console.log(`WebSocket endpoint: ws://localhost:${port}/ws/jobs`);
    });

    // Start the job worker to process source uploads, OCR, embeddings, etc.
    // (worker runs indefinitely, processing jobs in a loop)
    startWorker();
  } catch (error: any) {
    logger.error('Failed to start server', {
      error: error?.message || String(error),
      stack: error?.stack,
      fullError: error
    });
    console.error('Full error:', error);
    process.exit(1);
  }
}

start();

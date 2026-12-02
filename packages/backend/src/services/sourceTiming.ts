import { createLogger } from '../utils/logger.js';

const logger = createLogger('source-timing');

export function logSourceTiming(sourceId: string, stage: string, start: number, success: boolean) {
  const end = Date.now();
  logger.info('source_stage', {
    sourceId,
    stage,
    startedAt: new Date(start).toISOString(),
    endedAt: new Date(end).toISOString(),
    durationMs: end - start,
    status: success ? 'success' : 'failed',
  });
}

export async function timeSourceStage<T>(sourceId: string, stage: string, run: () => T | Promise<T>): Promise<T> {
  const start = Date.now();
  let success = false;
  try {
    const result = await run();
    success = true;
    return result;
  } finally {
    logSourceTiming(sourceId, stage, start, success);
  }
}

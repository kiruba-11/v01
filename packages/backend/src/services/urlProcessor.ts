import { createLogger } from '../utils/logger.js';
import { extractYouTubeVideoId, extractYouTubeSource, extractWebArticle } from './ingestion.js';
import { processVideoDeepRead } from './deepRead.js';
import { processYouTubeVideo, processYouTubeVideoWithRetry } from './youtube.js';
import { createChunks, Chunk } from './chunking.js';
import { timeSourceStage } from './sourceTiming.js';
import { detectLanguage } from './language.js';
import { generateEmbedding } from './embeddings.js';
import { v4 as uuidv4 } from 'uuid';

const logger = createLogger('url-processor');

export interface UrlProcessingConfig {
  enableDeepRead: boolean;
  enableVisionPass: boolean;
}

export interface UrlProcessingResult {
  title: string;
  text: string;
  chunks: Chunk[];
  sourceStatus: string;
  statusReason: string;
  metadataJson: string;
  language: string;
  detectedLanguage: string;
  fileType: string;
  fileSize: number;
}

/**
 * Process a URL source (website article or YouTube video)
 */
export async function processUrlSource(
  sourceId: string,
  url: string,
  requestedLanguage: string,
  config: UrlProcessingConfig
): Promise<UrlProcessingResult> {
  logger.info(`Processing URL source: ${sourceId}`, { sourceId, url });

  const videoId = extractYouTubeVideoId(url);
  const isYouTube = videoId !== null;

  let title = url;
  let text = '';
  let chunks: Chunk[] = [];
  let sourceStatus = 'completed';
  let statusReason = 'Successfully extracted.';
  let metadataJson: string | null = null;
  let fileType = 'text/html';

  if (isYouTube) {
    // YouTube processing with enhanced extraction
    try {
      if (config.enableDeepRead) {
        logger.info('Running Deep Read for YouTube video', { sourceId, videoId });
        const deepResult = await processVideoDeepRead(url, videoId);

        title = deepResult.title;
        text = deepResult.text;
        chunks = deepResult.chunksWithMetadata;
        sourceStatus = deepResult.coverage.isMusicTrack ? 'music_track' : 'deep_read_completed';
        statusReason = `Deep read completed. Tiers run: [${deepResult.coverage.tiersRun.join(', ')}]. Skipped: [${deepResult.coverage.skippedReasons.join('; ')}].`;
        metadataJson = JSON.stringify({
          sourceType: 'youtube_deep_read',
          url,
          videoId,
          author: deepResult.channel,
          ...deepResult.coverage,
          globalSummary: deepResult.globalSummary,
          disclaimer: deepResult.disclaimer,
        });
      } else {
        // Standard YouTube extraction with enhanced fallback strategies
        logger.info('Running enhanced YouTube extraction', { sourceId, videoId });
        const youtubeResult = await processYouTubeVideoWithRetry(url, {
          languagePreferences: requestedLanguage === 'auto' ? ['en'] : [requestedLanguage],
          enableWhisperFallback: false, // Only use whisper in deep read mode
          maxRetries: 3,
        });

        title = youtubeResult.metadata.title;
        text = youtubeResult.fullText;
        chunks = youtubeResult.chunksWithMetadata;
        sourceStatus = youtubeResult.metadata.isMusicTrack ? 'music_track' :
          youtubeResult.processingMethod === 'metadata_only' ? 'metadata_only' : 'completed';
        statusReason = youtubeResult.warnings.length > 0
          ? youtubeResult.warnings.join('; ')
          : `Transcript extracted via ${youtubeResult.processingMethod}.`;
        metadataJson = JSON.stringify({
          ...youtubeResult.metadata,
          processingMethod: youtubeResult.processingMethod,
          warnings: youtubeResult.warnings,
          transcriptSegments: youtubeResult.transcript.length,
        });
      }
    } catch (ytErr: any) {
      logger.warn(`YouTube ingestion failed: ${url}`, { error: ytErr.message });

      // Fallback to legacy extraction
      try {
        const ytResult = await extractYouTubeSource(url);
        title = ytResult.title;
        text = ytResult.text;
        chunks = ytResult.chunksWithMetadata;
        sourceStatus = ytResult.status;
        statusReason = ytResult.reason;
        metadataJson = JSON.stringify(ytResult.metadata);
      } catch (legacyErr: any) {
        sourceStatus = 'network_error';
        statusReason = legacyErr.message || 'YouTube ingestion failed.';
        text = `YouTube Video: ${title}\nURL: ${url}\nStatus: network_error\nReason: ${statusReason}`;
        chunks = createChunks(text, { sourceType: 'youtube', url, videoId }, 1000, 200);
        metadataJson = JSON.stringify({ sourceType: 'youtube', url, videoId, error: legacyErr.message });
      }
    }
    fileType = 'video/youtube';
  } else {
    // Web article extraction
    const webResult = await extractWebArticle(url);
    title = webResult.title;
    text = webResult.text;
    chunks = createChunks(text, webResult.metadata, 1000, 200);
    sourceStatus = 'completed';
    statusReason = 'Web article successfully extracted.';
    metadataJson = JSON.stringify(webResult.metadata);
    fileType = 'text/html';
  }

  // Detect language
  const detected = detectLanguage(text);
  const effectiveLanguage = requestedLanguage === 'auto' ? detected.code : requestedLanguage;

  return {
    title,
    text,
    chunks,
    sourceStatus,
    statusReason,
    metadataJson: metadataJson || '{}',
    language: effectiveLanguage,
    detectedLanguage: detected.code,
    fileType,
    fileSize: Buffer.byteLength(text, 'utf8'),
  };
}

/**
 * Process a file source (PDF, DOCX, etc.)
 */
export async function processFileSource(
  sourceId: string,
  filePath: string,
  mimeType: string,
  requestedLanguage: string,
  onStage?: (stage: 'extracting' | 'preparing' | 'chunking') => Promise<void>,
) {
  const { parseDocument } = await import('./documentParser.js');

  await onStage?.('extracting');
  const parsedDoc = await timeSourceStage(sourceId, 'extraction', () => parseDocument(filePath, mimeType, {
    enableOcr: true,
    extractTables: true,
  }));

  await onStage?.('preparing');
  const { detected, metadataJson } = await timeSourceStage(sourceId, 'document_processing', () => ({
    detected: detectLanguage(parsedDoc.text),
    metadataJson: JSON.stringify({
      ...parsedDoc.metadata,
      extractionMethod: parsedDoc.extractionMethod,
      warnings: parsedDoc.warnings,
      pages: parsedDoc.pages.length,
    }),
  }));

  await onStage?.('chunking');
  const chunks = await timeSourceStage(sourceId, 'chunking', () => createChunks(parsedDoc.text, {
    ...parsedDoc.metadata,
    extractionMethod: parsedDoc.extractionMethod,
    warnings: parsedDoc.warnings,
  }, 1000, 200));

  return {
    chunks,
    metadataJson,
    language: requestedLanguage === 'auto' ? detected.code : requestedLanguage,
    detectedLanguage: detected.code,
  };
}

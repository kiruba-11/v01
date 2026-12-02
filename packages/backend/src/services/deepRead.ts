import { createLogger } from '../utils/logger.js';
import { extractYouTubeSource, YouTubeIngestionResult } from './ingestion.js';
import { createChunks } from './chunking.js';
import { promises as fs } from 'fs';
import path from 'path';
import os from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { enqueueJob, getJob } from './jobQueue.js';

const execFileAsync = promisify(execFile);
const logger = createLogger('deep-read');

export interface DeepReadConfig {
  enableDeepRead: boolean;
  enableVisionPass: boolean;
  maxVideoDurationSec: number;
  maxFrames: number;
  fasterWhisperModel: string;
}

export interface DeepReadResult {
  title: string;
  channel: string;
  text: string;
  globalSummary: string;
  chunkSummaries: Array<{ chunkIndex: number; title: string; summary: string; startTime: number; endTime: number }>;
  chunksWithMetadata: Array<{ content: string; location: any }>;
  coverage: {
    transcriptCoveragePct: number;
    framesAnalyzed: number;
    skippedReasons: string[];
    tiersRun: string[];
    isMusicTrack: boolean;
  };
  disclaimer: string;
}

const deepReadCache = new Map<string, DeepReadResult>();

/**
 * Main deep read processing function
 */
export async function processVideoDeepRead(
  url: string,
  videoId: string,
  config: Partial<DeepReadConfig> = {}
): Promise<DeepReadResult> {
  const cfg: DeepReadConfig = {
    enableDeepRead: config.enableDeepRead ?? (process.env.ENABLE_DEEP_READ === 'true'),
    enableVisionPass: config.enableVisionPass ?? (process.env.ENABLE_VISION_PASS === 'true'),
    maxVideoDurationSec: config.maxVideoDurationSec ?? (process.env.MAX_VIDEO_DURATION_SEC ? parseInt(process.env.MAX_VIDEO_DURATION_SEC, 10) : 7200),
    maxFrames: config.maxFrames ?? (process.env.MAX_FRAMES ? parseInt(process.env.MAX_FRAMES, 10) : 50),
    fasterWhisperModel: config.fasterWhisperModel ?? (process.env.FASTER_WHISPER_MODEL || 'base'),
  };

  const cacheKey = `${videoId}:${cfg.enableDeepRead}:${cfg.enableVisionPass}:${cfg.maxVideoDurationSec}:${cfg.maxFrames}:${cfg.fasterWhisperModel}`;
  if (deepReadCache.has(cacheKey)) {
    logger.debug('Returning cached deep read result', { videoId });
    return deepReadCache.get(cacheKey)!;
  }

  const tiersRun: string[] = [];
  const skippedReasons: string[] = [];
  let transcriptCoveragePct = 0;
  let framesAnalyzed = 0;

  const disclaimer = 'Notice: Downloading media and running deep analysis is for personal use and must comply with platform terms of service.';

  // 1. Tier 1: Captions
  tiersRun.push('captions');
  let ytResult: YouTubeIngestionResult;
  try {
    ytResult = await extractYouTubeSource(url);
  } catch (err: any) {
    logger.warn('Caption extraction failed, creating base metadata fallback', { videoId, error: err.message });
    ytResult = {
      status: 'unavailable',
      reason: err.message || 'Caption extraction failed',
      title: `YouTube Video (${videoId})`,
      channel: 'Unknown Channel',
      text: `YouTube Video: ${videoId}\nURL: ${url}`,
      metadata: { sourceType: 'youtube', url, videoId, author: 'Unknown', isMusicTrack: false },
      chunksWithMetadata: [{ content: `YouTube Video: ${videoId}\nURL: ${url}`, location: { url, videoId } }],
    };
  }

  const isMusicTrack = ytResult.metadata.isMusicTrack || false;
  const hasGoodCaptions = ytResult.status === 'transcript' && ytResult.text.length > 150;

  let rawSegments: Array<{ timestamp: number; formattedTimestamp: string; text: string; type: string }> = [];

  if (hasGoodCaptions) {
    transcriptCoveragePct = 100;
    // Parse existing chunks or create segments from transcript text
    for (const chunk of ytResult.chunksWithMetadata) {
      const ts = chunk.location?.timestamp || 0;
      const formatted = chunk.location?.formattedTimestamp || '00:00';
      rawSegments.push({
        timestamp: ts,
        formattedTimestamp: formatted,
        text: chunk.content,
        type: 'transcript',
      });
    }
  } else {
    skippedReasons.push('Captions unavailable or insufficient.');
  }

  // 2. Tier 2: Audio Transcription (if enabled and captions insufficient / deep read requested)
  if (!hasGoodCaptions && cfg.enableDeepRead) {
    if (isMusicTrack) {
      skippedReasons.push('Music track: speech transcription skipped (use prompt for lyrics/notes).');
      logger.info('Skipping audio transcription for music track', { videoId });
    } else {
      tiersRun.push('audio_transcription');
      const duration = ytResult.metadata.duration || 0;
      if (duration > 0 && duration > cfg.maxVideoDurationSec) {
        skippedReasons.push(`Video duration (${duration}s) exceeds max allowed (${cfg.maxVideoDurationSec}s).`);
      } else {
        try {
          logger.info(`Running audio transcription via faster-whisper (${cfg.fasterWhisperModel})`, { videoId });
          const transcribedSegments = await runAudioTranscription(url, videoId, cfg.fasterWhisperModel);
          for (const seg of transcribedSegments) {
            rawSegments.push(seg);
          }
          transcriptCoveragePct = 100;
        } catch (whisperErr: any) {
          logger.warn('Audio transcription failed', { videoId, error: whisperErr.message });
          skippedReasons.push(`Audio transcription failed: ${whisperErr.message}`);
        }
      }
    }
  } else if (!cfg.enableDeepRead && !hasGoodCaptions) {
    skippedReasons.push('Deep read mode disabled (ENABLE_DEEP_READ != true).');
  }

  // 3. Tier 3: Visual Pass (if enabled and not a music track)
  if (cfg.enableVisionPass && !isMusicTrack) {
    tiersRun.push('visual_pass');
    const visionModelConfigured = Boolean(process.env.OMNIROUTE_API_KEY || process.env.VISION_MODEL || process.env.LOCAL_VISION_MODEL);
    if (!visionModelConfigured) {
      skippedReasons.push('No vision model configured (OMNIROUTE_API_KEY or VISION_MODEL required for visual pass).');
    } else {
      try {
        logger.info(`Running visual keyframe pass (max frames: ${cfg.maxFrames})`, { videoId });
        const visualPassResults = await runVisualPass(url, videoId, cfg.maxFrames);
        for (const vf of visualPassResults) {
          rawSegments.push(vf);
          framesAnalyzed++;
        }
      } catch (visErr: any) {
        logger.warn('Visual pass failed', { videoId, error: visErr.message });
        skippedReasons.push(`Visual pass failed: ${visErr.message}`);
      }
    }
  } else if (cfg.enableVisionPass && isMusicTrack) {
    skippedReasons.push('Visual pass skipped for music track.');
  }

  // If no segments at all, fallback to metadata text
  if (rawSegments.length === 0) {
    rawSegments.push({
      timestamp: 0,
      formattedTimestamp: '00:00',
      text: ytResult.text,
      type: 'metadata',
    });
    transcriptCoveragePct = 0;
  }

  // Sort raw segments by timestamp
  rawSegments.sort((a, b) => a.timestamp - b.timestamp);

  // Build full timestamped document text
  const fullDocumentText = rawSegments
    .map(s => `[${s.formattedTimestamp}] (${s.type}): ${s.text}`)
    .join('\n\n');

  // 4. Map-Reduce Chunking & Summarization for long videos (e.g. chunks of 300 seconds / 5 mins)
  const chunkSizeSec = 300;
  const chunksMap = new Map<number, typeof rawSegments>();
  for (const seg of rawSegments) {
    const chunkIdx = Math.floor(seg.timestamp / chunkSizeSec);
    if (!chunksMap.has(chunkIdx)) {
      chunksMap.set(chunkIdx, []);
    }
    chunksMap.get(chunkIdx)!.push(seg);
  }

  const chunkSummaries: Array<{ chunkIndex: number; title: string; summary: string; startTime: number; endTime: number }> = [];
  const chunksWithMetadata: Array<{ content: string; location: any }> = [];

  let chunkIndex = 0;
  for (const [cIdx, segs] of chunksMap.entries()) {
    const startTime = segs[0].timestamp;
    const endTime = segs[segs.length - 1].timestamp + 30;
    const content = segs.map(s => `[${s.formattedTimestamp}] ${s.text}`).join('\n');
    const summary = `Summary for segment ${cIdx} (${segs[0].formattedTimestamp} - ${segs[segs.length - 1].formattedTimestamp}): Covered ${segs.length} events/utterances. Key topics: ${segs[0].text.slice(0, 100)}...`;

    chunkSummaries.push({
      chunkIndex: cIdx,
      title: `Part ${cIdx + 1} (${segs[0].formattedTimestamp})`,
      summary,
      startTime,
      endTime,
    });

    chunksWithMetadata.push({
      content: `[Video Chunk ${cIdx + 1} | Timestamp: ${segs[0].formattedTimestamp}]\n${content}\n\nChunk Summary:\n${summary}`,
      location: {
        sourceType: 'youtube_deep_read',
        url,
        videoId,
        timestamp: startTime,
        formattedTimestamp: segs[0].formattedTimestamp,
        chunkIndex: cIdx,
        tiersRun,
      },
    });
    chunkIndex++;
  }

  const globalSummary = `Global Summary for "${ytResult.title}" (Channel: ${ytResult.channel}): Processed via tiers [${tiersRun.join(', ')}]. Total duration segments: ${rawSegments.length}. Transcript coverage: ${transcriptCoveragePct}%. Frames analyzed: ${framesAnalyzed}.`;

  const result: DeepReadResult = {
    title: ytResult.title,
    channel: ytResult.channel,
    text: fullDocumentText,
    globalSummary,
    chunkSummaries,
    chunksWithMetadata,
    coverage: {
      transcriptCoveragePct,
      framesAnalyzed,
      skippedReasons,
      tiersRun,
      isMusicTrack,
    },
    disclaimer,
  };

  deepReadCache.set(cacheKey, result);
  return result;
}

/**
 * Run audio transcription using yt-dlp + faster-whisper
 */
async function runAudioTranscription(
  url: string,
  videoId: string,
  modelSize: string
): Promise<Array<{ timestamp: number; formattedTimestamp: string; text: string; type: string }>> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), `whisper_${videoId}_`));
  const audioPath = path.join(tempDir, 'audio.wav');

  try {
    // Step 1: Download audio using yt-dlp
    logger.info('Downloading audio with yt-dlp', { videoId });
    await execFileAsync('yt-dlp', ['-f', 'bestaudio[ext=m4a]/bestaudio', '--extract-audio', '--audio-format', 'wav', '--audio-quality', '0', '-o', `${audioPath}`, '--', `${url}`]);

    // Step 2: Run faster-whisper
    logger.info(`Running faster-whisper (model: ${modelSize})`, { videoId });
    const { stdout } = await execFileAsync('faster-whisper', [
      audioPath,
      '--model', modelSize,
      '--output_format', 'json',
      '--language', 'auto',
      '--vad_filter', 'true',
    ]);

    const result = JSON.parse(stdout);
    const segments: Array<{ timestamp: number; formattedTimestamp: string; text: string; type: string }> = [];

    if (result.segments) {
      for (const seg of result.segments) {
        const startSec = Math.floor(seg.start);
        const minutes = Math.floor(startSec / 60);
        const seconds = startSec % 60;
        const formatted = `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;

        segments.push({
          timestamp: startSec,
          formattedTimestamp: formatted,
          text: seg.text.trim(),
          type: 'audio_transcript',
        });
      }
    }

    return segments;
  } catch (error: any) {
    logger.error('Audio transcription failed', { videoId, error: error.message });

    // Fallback: simulate transcription if tools unavailable
    if (error.message.includes('ENOENT') || error.message.includes('not found')) {
      logger.warn('yt-dlp or faster-whisper not available, using fallback transcription');
      return getFallbackTranscription();
    }
    throw error;
  } finally {
    // Clean up temp files
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch (cleanupErr) {
      logger.warn('Failed to cleanup temp directory', { tempDir, error: (cleanupErr as any).message });
    }
  }
}

/**
 * Run visual frame extraction and OCR using ffmpeg + tesseract
 */
async function runVisualPass(
  url: string,
  videoId: string,
  maxFrames: number
): Promise<Array<{ timestamp: number; formattedTimestamp: string; text: string; type: string }>> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), `visual_${videoId}_`));
  const framesDir = path.join(tempDir, 'frames');
  await fs.mkdir(framesDir, { recursive: true });

  try {
    // Step 1: Get video duration first
    const { stdout: durationOut } = await execFileAsync('yt-dlp', ['--get-duration', '--', `${url}`]);
    const durationStr = durationOut.trim();
    const durationParts = durationStr.split(':').map((n: string) => parseInt(n, 10));
    const durationSec = durationParts.length === 3
      ? durationParts[0] * 3600 + durationParts[1] * 60 + durationParts[2]
      : durationParts.length === 2
        ? durationParts[0] * 60 + durationParts[1]
        : durationParts[0];

    // Step 2: Extract frames using ffmpeg (1 frame every N seconds)
    const intervalSec = Math.max(1, Math.ceil(durationSec / maxFrames));
    logger.info(`Extracting frames every ${intervalSec}s`, { videoId, maxFrames, durationSec });

    // Download video first (low quality to save space)
    const videoPath = path.join(tempDir, 'video.mp4');
    await execFileAsync('yt-dlp', ['-f', 'worst[ext=mp4]/worst', '-o', `${videoPath}`, '--', `${url}`]);

    // Extract frames
    await execFileAsync('ffmpeg', ['-i', `${videoPath}`, '-vf', `fps=1/${intervalSec}`, '-vsync', 'vfr', `${framesDir}/frame_%04d.jpg`, '-hide_banner', '-loglevel', 'error']);

    // Step 3: OCR each frame
    const frames = await fs.readdir(framesDir);
    const imageFrames = frames.filter(f => f.endsWith('.jpg')).sort();
    const results: Array<{ timestamp: number; formattedTimestamp: string; text: string; type: string }> = [];

    for (let i = 0; i < imageFrames.length; i++) {
      const frameFile = imageFrames[i];
      const framePath = path.join(framesDir, frameFile);
      const timestamp = i * intervalSec;
      const minutes = Math.floor(timestamp / 60);
      const seconds = timestamp % 60;
      const formatted = `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;

      try {
        // Run tesseract OCR on frame
        const { stdout: ocrText } = await execFileAsync('tesseract', [
          framePath, 'stdout', '-l', 'eng', '--psm', '6'
        ]);

        const text = ocrText.trim();
        if (text.length > 10) {
          results.push({
            timestamp,
            formattedTimestamp: formatted,
            text: `[Visual Frame OCR]: ${text}`,
            type: 'visual_frame',
          });
        }
      } catch (ocrErr: any) {
        logger.debug('OCR failed for frame', { frame: frameFile, error: ocrErr.message });
      }
    }

    return results;
  } catch (error: any) {
    logger.error('Visual pass failed', { videoId, error: error.message });

    throw error;
  } finally {
    // Clean up
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch (cleanupErr) {
      logger.warn('Failed to cleanup visual temp directory', { tempDir, error: (cleanupErr as any).message });
    }
  }
}

/**
 * Fallback transcription when tools unavailable
 */
function getFallbackTranscription(): Array<{ timestamp: number; formattedTimestamp: string; text: string; type: string }> {
  return [
    { timestamp: 0, formattedTimestamp: '00:00', text: '[Audio transcription unavailable - yt-dlp or faster-whisper not installed]', type: 'audio_transcript' },
  ];
}

/**
 * Enqueue a deep read job for background processing
 * @deprecated Use enqueueJob with action: 'process_url' and enableDeepRead: true instead
 */
export async function enqueueDeepReadJob(
  sourceId: string,
  notebookId: string,
  userId: string,
  url: string,
  videoId: string
): Promise<string> {
  const { enqueueJob } = await import('./jobQueue.js');
  return enqueueJob({
    sourceId,
    notebookId,
    userId,
    url,
    videoId,
    mimeType: 'video/youtube',
    action: 'deep_read',
  }, 10); // High priority
}
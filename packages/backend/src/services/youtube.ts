import { createLogger } from '../utils/logger.js';
import { promises as fs } from 'fs';
import path from 'path';
import os from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { YoutubeTranscript } from 'youtube-transcript';
import axios from 'axios';

const execFileAsync = promisify(execFile);
const logger = createLogger('youtube');

export interface YouTubeVideoMetadata {
  videoId: string;
  title: string;
  channel: string;
  channelId?: string;
  description: string;
  duration?: number; // in seconds
  uploadDate?: string;
  tags?: string[];
  chapters?: YouTubeChapter[];
  thumbnail?: string;
  viewCount?: number;
  likeCount?: number;
  category?: string;
  language?: string;
  isMusicTrack?: boolean;
  artist?: string;
  album?: string;
  releaseDate?: string;
  license?: string;
  location?: string;
  availability?: string;
}

export interface YouTubeChapter {
  title: string;
  startTime: number; // in seconds
  endTime?: number;
  startFormatted: string;
}

export interface YouTubeTranscriptSegment {
  text: string;
  offset: number; // in milliseconds
  duration?: number;
  startTime: number; // in seconds
  formattedTime: string;
}

export interface YouTubeProcessingResult {
  videoId: string;
  metadata: YouTubeVideoMetadata;
  transcript: YouTubeTranscriptSegment[];
  fullText: string;
  chunksWithMetadata: Array<{
    content: string;
    location: {
      videoId: string;
      timestamp: number;
      formattedTimestamp: string;
      chapterTitle?: string;
      chunkIndex: number;
    };
  }>;
  processingMethod: 'youtube-transcript' | 'yt-dlp' | 'whisper' | 'metadata_only';
  warnings: string[];
}

export interface YouTubeProcessingOptions {
  languagePreferences?: string[];
  enableWhisperFallback?: boolean;
  whisperModel?: string;
  maxRetries?: number;
  timeoutMs?: number;
}

/**
 * Extract YouTube video ID from various URL formats
 */
export function extractYouTubeVideoId(url: string): string | null {
  const regExp = /(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?|shorts)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/i;
  const match = url.match(regExp);
  return match ? match[1] : null;
}

/**
 * Check if yt-dlp is available
 */
export async function checkYtDlpAvailability(): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync('yt-dlp', ['--version']);
    return stdout.includes('yt-dlp') || stdout.includes('202');
  } catch {
    logger.warn('yt-dlp not available');
    return false;
  }
}

/**
 * Check if faster-whisper is available
 */
export async function checkWhisperAvailability(): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync('faster-whisper', ['--help']);
    return stdout.includes('faster-whisper') || stdout.includes('whisper');
  } catch {
    logger.warn('faster-whisper not available');
    return false;
  }
}

/**
 * Fetch video metadata using yt-dlp
 */
export async function fetchVideoMetadata(videoId: string): Promise<YouTubeVideoMetadata> {
  const url = `https://www.youtube.com/watch?v=${videoId}`;

  try {
    const { stdout } = await execFileAsync('yt-dlp', ['--skip-download', '--print-json', '--no-warnings', '--', `${url}`]);

    const data = JSON.parse(stdout.trim());

    // Parse chapters if available
    const chapters: YouTubeChapter[] = [];
    if (data.chapters) {
      for (const chapter of data.chapters) {
        chapters.push({
          title: chapter.title,
          startTime: chapter.start_time,
          endTime: chapter.end_time,
          startFormatted: formatTime(chapter.start_time),
        });
      }
    }

    // Detect music track
    const isMusicTrack =
      data.channel?.toLowerCase().endsWith(' - topic') ||
      data.description?.toLowerCase().startsWith('provided to youtube by') ||
      data.title?.toLowerCase().includes(' - topic') ||
      Boolean(data.artist || data.album);

    return {
      videoId: data.id,
      title: data.title || `YouTube Video (${videoId})`,
      channel: data.channel || data.uploader || 'Unknown Channel',
      channelId: data.channel_id,
      description: data.description || '',
      duration: data.duration,
      uploadDate: data.upload_date,
      tags: data.tags || [],
      chapters,
      thumbnail: data.thumbnail || `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
      viewCount: data.view_count,
      likeCount: data.like_count,
      category: data.category,
      language: data.language,
      isMusicTrack,
      artist: data.artist,
      album: data.album,
      releaseDate: data.release_date,
      license: data.license,
      location: data.location,
      availability: data.availability,
    };
  } catch (error: any) {
    logger.warn('Failed to fetch metadata via yt-dlp', { videoId, error: error.message });
    throw error;
  }
}

/**
 * Fetch transcript using youtube-transcript library
 */
export async function fetchTranscriptViaLibrary(
  videoId: string,
  languagePreferences: string[] = ['en']
): Promise<YouTubeTranscriptSegment[]> {
  for (const lang of languagePreferences) {
    try {
      const transcriptItems = await YoutubeTranscript.fetchTranscript(videoId, { lang });
      if (transcriptItems && transcriptItems.length > 0) {
        return transcriptItems.map(item => ({
          text: item.text,
          offset: item.offset,
          duration: item.duration,
          startTime: Math.floor(item.offset / 1000),
          formattedTime: formatTime(Math.floor(item.offset / 1000)),
        }));
      }
    } catch (err: any) {
      logger.debug(`Failed to fetch transcript for ${lang}`, { videoId, error: err.message });
    }
  }

  // Try default (no language specified)
  try {
    const transcriptItems = await YoutubeTranscript.fetchTranscript(videoId);
    if (transcriptItems && transcriptItems.length > 0) {
      return transcriptItems.map(item => ({
        text: item.text,
        offset: item.offset,
        duration: item.duration,
        startTime: Math.floor(item.offset / 1000),
        formattedTime: formatTime(Math.floor(item.offset / 1000)),
      }));
    }
  } catch (err: any) {
    logger.debug('Failed to fetch default transcript', { videoId, error: err.message });
  }

  return [];
}

/**
 * Fetch transcript using yt-dlp
 */
export async function fetchTranscriptViaYtDlp(videoId: string): Promise<YouTubeTranscriptSegment[]> {
  const url = `https://www.youtube.com/watch?v=${videoId}`;

  try {
    // Try to get auto-generated captions
    const { stdout } = await execFileAsync('yt-dlp', ['--skip-download', '--write-auto-sub', '--sub-format', 'json3', '--sub-langs', 'en', '--print-json', '--no-warnings', '--', `${url}`]);

    // The subtitle file will be saved; we need to find and parse it
    // Alternative: use --get-subs to get subtitle URLs
    const { stdout: subStdout } = await execFileAsync('yt-dlp', ['--skip-download', '--get-subs', '--sub-langs', 'en', '--', `${url}`]);

    // Parse JSON3 format subtitle
    // This is complex; fallback to another method
    return [];
  } catch (error: any) {
    logger.debug('Failed to fetch transcript via yt-dlp', { videoId, error: error.message });
    return [];
  }
}

/**
 * Fetch transcript by downloading subtitle file
 */
export async function fetchTranscriptViaSubtitleFile(videoId: string, language: string = 'en'): Promise<YouTubeTranscriptSegment[]> {
  const url = `https://www.youtube.com/watch?v=${videoId}`;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), `yt_sub_${videoId}_`));

  try {
    // Download subtitles
    await execFileAsync('yt-dlp', ['--skip-download', '--write-auto-sub', '--write-sub', '--sub-format', 'json3', '--sub-langs', `${language}`, '-o', `${tempDir}/%(id)s.%(ext)s`, '--', `${url}`]);

    // Find the subtitle file
    const files = await fs.readdir(tempDir);
    const subFile = files.find(f => f.endsWith('.json3') || f.endsWith('.vtt') || f.endsWith('.srt'));

    if (!subFile) {
      return [];
    }

    const subPath = path.join(tempDir, subFile);
    const content = await fs.readFile(subPath, 'utf-8');

    if (subFile.endsWith('.json3')) {
      return parseJson3Subtitle(content);
    } else if (subFile.endsWith('.vtt')) {
      return parseVttSubtitle(content);
    } else if (subFile.endsWith('.srt')) {
      return parseSrtSubtitle(content);
    }

    return [];
  } catch (error: any) {
    logger.debug('Failed to fetch transcript via subtitle file', { videoId, error: error.message });
    return [];
  } finally {
    // Clean up
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch {}
  }
}

/**
 * Parse JSON3 format subtitle
 */
function parseJson3Subtitle(content: string): YouTubeTranscriptSegment[] {
  try {
    const data = JSON.parse(content);
    const segments: YouTubeTranscriptSegment[] = [];

    if (data.events) {
      for (const event of data.events) {
        if (event.segs) {
          const text = event.segs.map((s: any) => s.utf8 || '').join('');
          if (text.trim()) {
            const startTime = Math.floor((event.tStartMs || 0) / 1000);
            segments.push({
              text: text.trim(),
              offset: (event.tStartMs || 0),
              duration: event.dDurationMs,
              startTime,
              formattedTime: formatTime(startTime),
            });
          }
        }
      }
    }

    return segments;
  } catch {
    return [];
  }
}

/**
 * Parse VTT format subtitle
 */
function parseVttSubtitle(content: string): YouTubeTranscriptSegment[] {
  const segments: YouTubeTranscriptSegment[] = [];
  const lines = content.split('\n');

  let currentText = '';
  let currentStart = 0;

  for (const line of lines) {
    const timeMatch = line.match(/(\d{2}:\d{2}:\d{2}\.\d{3}) --> (\d{2}:\d{2}:\d{2}\.\d{3})/);
    if (timeMatch) {
      if (currentText.trim()) {
        segments.push({
          text: currentText.trim(),
          offset: currentStart * 1000,
          startTime: currentStart,
          formattedTime: formatTime(currentStart),
        });
      }
      currentStart = parseVttTime(timeMatch[1]);
      currentText = '';
    } else if (line.trim() && !line.startsWith('WEBVTT') && !line.startsWith('NOTE')) {
      currentText += line + ' ';
    }
  }

  // Add last segment
  if (currentText.trim()) {
    segments.push({
      text: currentText.trim(),
      offset: currentStart * 1000,
      startTime: currentStart,
      formattedTime: formatTime(currentStart),
    });
  }

  return segments;
}

/**
 * Parse SRT format subtitle
 */
function parseSrtSubtitle(content: string): YouTubeTranscriptSegment[] {
  const segments: YouTubeTranscriptSegment[] = [];
  const blocks = content.trim().split('\n\n');

  for (const block of blocks) {
    const lines = block.split('\n');
    if (lines.length >= 3) {
      const timeLine = lines[1];
      const timeMatch = timeLine.match(/(\d{2}:\d{2}:\d{2},\d{3}) --> (\d{2}:\d{2}:\d{2},\d{3})/);
      if (timeMatch) {
        const startTime = parseSrtTime(timeMatch[1]);
        const text = lines.slice(2).join(' ').trim();
        if (text) {
          segments.push({
            text,
            offset: startTime * 1000,
            startTime,
            formattedTime: formatTime(startTime),
          });
        }
      }
    }
  }

  return segments;
}

/**
 * Parse VTT time format (HH:MM:SS.mmm)
 */
function parseVttTime(timeStr: string): number {
  const [hours, minutes, seconds] = timeStr.split(':');
  const [secs, millis] = seconds.split('.');
  return parseInt(hours) * 3600 + parseInt(minutes) * 60 + parseInt(secs) + parseInt(millis) / 1000;
}

/**
 * Parse SRT time format (HH:MM:SS,mmm)
 */
function parseSrtTime(timeStr: string): number {
  const [hours, minutes, seconds] = timeStr.split(':');
  const [secs, millis] = seconds.split(',');
  return parseInt(hours) * 3600 + parseInt(minutes) * 60 + parseInt(secs) + parseInt(millis) / 1000;
}

/**
 * Format seconds to MM:SS or HH:MM:SS
 */
export function formatTime(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;

  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

/**
 * Run Whisper transcription on video audio
 */
export async function transcribeWithWhisper(
  videoId: string,
  model: string = 'base',
  language: string = 'auto'
): Promise<YouTubeTranscriptSegment[]> {
  const url = `https://www.youtube.com/watch?v=${videoId}`;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), `whisper_${videoId}_`));
  const audioPath = path.join(tempDir, 'audio.wav');

  try {
    // Download audio using yt-dlp
    logger.info('Downloading audio for Whisper transcription', { videoId });
    await execFileAsync('yt-dlp', ['-f', 'bestaudio[ext=m4a]/bestaudio', '--extract-audio', '--audio-format', 'wav', '--audio-quality', '0', '-o', `${audioPath}`, '--', `${url}`]);

    // Run faster-whisper
    logger.info(`Running faster-whisper (model: ${model})`, { videoId });
    const { stdout } = await execFileAsync('faster-whisper', [
      audioPath,
      '--model', model,
      '--output_format', 'json',
      '--language', language,
      '--vad_filter', 'true',
    ]);

    const result = JSON.parse(stdout);
    const segments: YouTubeTranscriptSegment[] = [];

    if (result.segments) {
      for (const seg of result.segments) {
        const startSec = Math.floor(seg.start);
        segments.push({
          startTime: startSec,
          formattedTime: formatTime(startSec),
          text: seg.text.trim(),
          offset: seg.start * 1000,
          duration: (seg.end - seg.start) * 1000,
        });
      }
    }

    return segments;
  } catch (error: any) {
    logger.error('Whisper transcription failed', { videoId, error: error.message });
    throw error;
  } finally {
    // Clean up
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch (cleanupErr) {
      logger.warn('Failed to cleanup temp directory', { tempDir, error: (cleanupErr as any).message });
    }
  }
}

/**
 * Create topic-based chunks from transcript segments
 */
export function createTopicBasedChunks(
  segments: YouTubeTranscriptSegment[],
  metadata: YouTubeVideoMetadata,
  options: {
    maxChunkDuration?: number; // in seconds
    minChunkDuration?: number;
    targetChunkSize?: number; // in characters
  } = {}
): Array<{ content: string; location: any }> {
  const maxChunkDuration = options.maxChunkDuration || 300; // 5 minutes
  const minChunkDuration = options.minChunkDuration || 60; // 1 minute
  const targetChunkSize = options.targetChunkSize || 2000;

  const chunks: Array<{ content: string; location: any }> = [];

  // If we have chapters, use them as boundaries
  if (metadata.chapters && metadata.chapters.length > 0) {
    return createChapterBasedChunks(segments, metadata);
  }

  // Otherwise, use time-based chunking with topic detection
  let currentChunk: YouTubeTranscriptSegment[] = [];
  let currentChunkStart = 0;
  let chunkIndex = 0;

  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];

    if (currentChunk.length === 0) {
      currentChunkStart = segment.startTime;
    }

    currentChunk.push(segment);

    const chunkDuration = segment.startTime - currentChunkStart;
    const chunkText = currentChunk.map(s => s.text).join(' ');
    const chunkSize = chunkText.length;

    // Check if we should create a chunk
    const isLastSegment = i === segments.length - 1;
    const shouldSplit =
      chunkDuration >= maxChunkDuration ||
      (chunkDuration >= minChunkDuration && chunkSize >= targetChunkSize) ||
      isLastSegment;

    if (shouldSplit && currentChunk.length > 0) {
      const content = currentChunk.map(s => `[${s.formattedTime}] ${s.text}`).join('\n');
      const chapterTitle = findChapterAtTime(metadata.chapters || [], currentChunkStart);

      chunks.push({
        content: content.trim(),
        location: {
          videoId: metadata.videoId,
          timestamp: currentChunkStart,
          formattedTimestamp: formatTime(currentChunkStart),
          chapterTitle,
          chunkIndex,
        },
      });

      currentChunk = [];
      chunkIndex++;
    }
  }

  return chunks;
}

/**
 * Create chunks based on video chapters
 */
function createChapterBasedChunks(
  segments: YouTubeTranscriptSegment[],
  metadata: YouTubeVideoMetadata
): Array<{ content: string; location: any }> {
  const chunks: Array<{ content: string; location: any }> = [];
  const chapters = metadata.chapters || [];

  for (let i = 0; i < chapters.length; i++) {
    const chapter = chapters[i];
    const nextChapter = chapters[i + 1];
    const chapterEnd = nextChapter ? nextChapter.startTime : (metadata.duration || Infinity);

    // Find segments in this chapter
    const chapterSegments = segments.filter(s =>
      s.startTime >= chapter.startTime && s.startTime < chapterEnd
    );

    if (chapterSegments.length === 0) {
      // Create empty chunk for chapter with no transcript
      chunks.push({
        content: `[Chapter: ${chapter.title}] No transcript available for this section.`,
        location: {
          videoId: metadata.videoId,
          timestamp: chapter.startTime,
          formattedTimestamp: chapter.startFormatted,
          chapterTitle: chapter.title,
          chunkIndex: i,
        },
      });
      continue;
    }

    // If chapter is long, split it further
    if (chapterEnd - chapter.startTime > 300) {
      // Split long chapters into 5-minute chunks
      const subChunks = splitSegmentsByTime(chapterSegments, 300, chapter.startTime);
      for (let j = 0; j < subChunks.length; j++) {
        const content = subChunks[j].map(s => `[${s.formattedTime}] ${s.text}`).join('\n');
        chunks.push({
          content: content.trim(),
          location: {
            videoId: metadata.videoId,
            timestamp: subChunks[j][0].startTime,
            formattedTimestamp: subChunks[j][0].formattedTime,
            chapterTitle: `${chapter.title} (Part ${j + 1})`,
            chunkIndex: chunks.length,
          },
        });
      }
    } else {
      const content = chapterSegments.map(s => `[${s.formattedTime}] ${s.text}`).join('\n');
      chunks.push({
        content: content.trim(),
        location: {
          videoId: metadata.videoId,
          timestamp: chapter.startTime,
          formattedTimestamp: chapter.startFormatted,
          chapterTitle: chapter.title,
          chunkIndex: chunks.length,
        },
      });
    }
  }

  // Add any segments before first chapter
  const firstChapterStart = chapters[0]?.startTime || 0;
  const beforeFirstChapter = segments.filter(s => s.startTime < firstChapterStart);
  if (beforeFirstChapter.length > 0) {
    const content = beforeFirstChapter.map(s => `[${s.formattedTime}] ${s.text}`).join('\n');
    chunks.unshift({
      content: content.trim(),
      location: {
        videoId: metadata.videoId,
        timestamp: beforeFirstChapter[0].startTime,
        formattedTimestamp: beforeFirstChapter[0].formattedTime,
        chapterTitle: 'Introduction',
        chunkIndex: 0,
      },
    });
  }

  return chunks;
}

/**
 * Split segments by time duration
 */
function splitSegmentsByTime(
  segments: YouTubeTranscriptSegment[],
  maxDuration: number,
  baseTime: number
): YouTubeTranscriptSegment[][] {
  const chunks: YouTubeTranscriptSegment[][] = [];
  let currentChunk: YouTubeTranscriptSegment[] = [];
  let chunkStart = baseTime;

  for (const segment of segments) {
    if (currentChunk.length === 0) {
      chunkStart = segment.startTime;
    }

    currentChunk.push(segment);

    if (segment.startTime - chunkStart >= maxDuration) {
      chunks.push(currentChunk);
      currentChunk = [];
    }
  }

  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }

  return chunks;
}

/**
 * Find chapter title at a given timestamp
 */
function findChapterAtTime(chapters: YouTubeChapter[], timestamp: number): string | undefined {
  for (let i = chapters.length - 1; i >= 0; i--) {
    if (timestamp >= chapters[i].startTime) {
      return chapters[i].title;
    }
  }
  return undefined;
}

/**
 * Main YouTube processing function with multiple fallback strategies
 */
export async function processYouTubeVideo(
  url: string,
  options: YouTubeProcessingOptions = {}
): Promise<YouTubeProcessingResult> {
  const videoId = extractYouTubeVideoId(url);
  if (!videoId) {
    throw new Error('Invalid YouTube URL format');
  }

  const languagePreferences = options.languagePreferences || ['en'];
  const enableWhisperFallback = options.enableWhisperFallback ?? true;
  const whisperModel = options.whisperModel || 'base';
  const maxRetries = options.maxRetries ?? 3;
  const timeoutMs = options.timeoutMs || 300000; // 5 minutes

  const warnings: string[] = [];
  let transcript: YouTubeTranscriptSegment[] = [];
  let processingMethod: YouTubeProcessingResult['processingMethod'] = 'metadata_only';
  let metadata: YouTubeVideoMetadata;

  // Step 1: Fetch metadata (always try this first)
  try {
    metadata = await fetchVideoMetadata(videoId);
  } catch (error: any) {
    // Fallback to basic metadata
    warnings.push(`Failed to fetch full metadata: ${error.message}`);
    metadata = {
      videoId,
      title: `YouTube Video (${videoId})`,
      channel: 'Unknown Channel',
      description: '',
      isMusicTrack: false,
      thumbnail: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
    };
  }

  // Step 2: Try youtube-transcript library
  logger.info('Attempting transcript extraction via youtube-transcript', { videoId });
  transcript = await fetchTranscriptViaLibrary(videoId, languagePreferences);

  if (transcript.length > 0) {
    processingMethod = 'youtube-transcript';
    logger.info('Successfully extracted transcript via youtube-transcript', { videoId, segments: transcript.length });
  }

  // Step 3: Try yt-dlp subtitle download if library failed
  if (transcript.length === 0) {
    logger.info('Attempting transcript extraction via yt-dlp subtitles', { videoId });
    transcript = await fetchTranscriptViaSubtitleFile(videoId, languagePreferences[0]);

    if (transcript.length > 0) {
      processingMethod = 'yt-dlp';
      logger.info('Successfully extracted transcript via yt-dlp', { videoId, segments: transcript.length });
    }
  }

  // Step 4: Try Whisper if enabled and previous methods failed
  if (transcript.length === 0 && enableWhisperFallback) {
    const whisperAvailable = await checkWhisperAvailability();
    const ytDlpAvailable = await checkYtDlpAvailability();

    if (whisperAvailable && ytDlpAvailable && !metadata.isMusicTrack) {
      logger.info('Attempting Whisper transcription fallback', { videoId });
      try {
        transcript = await transcribeWithWhisper(videoId, whisperModel);
        if (transcript.length > 0) {
          processingMethod = 'whisper';
          logger.info('Successfully transcribed with Whisper', { videoId, segments: transcript.length });
        }
      } catch (whisperErr: any) {
        warnings.push(`Whisper transcription failed: ${whisperErr.message}`);
      }
    } else {
      if (!whisperAvailable) warnings.push('faster-whisper not installed');
      if (!ytDlpAvailable) warnings.push('yt-dlp not installed');
      if (metadata.isMusicTrack) warnings.push('Music track detected - skipping Whisper transcription');
    }
  }

  // Step 5: If still no transcript, create metadata-only result
  if (transcript.length === 0) {
    processingMethod = 'metadata_only';
    warnings.push('No transcript available - using metadata only');

    // Create a single segment from metadata
    transcript = [{
      text: `YouTube Video: ${metadata.title}\nChannel: ${metadata.channel}\nURL: ${url}\n\n${metadata.description || 'No description available.'}`,
      offset: 0,
      startTime: 0,
      formattedTime: '00:00',
    }];
  }

  // Build full text
  const fullText = transcript.map(s => `[${s.formattedTime}] ${s.text}`).join('\n');

  // Create topic-based chunks
  const chunksWithMetadata = createTopicBasedChunks(transcript, metadata);

  return {
    videoId,
    metadata,
    transcript,
    fullText,
    chunksWithMetadata,
    processingMethod,
    warnings,
  };
}

/**
 * Process YouTube video with retry logic
 */
export async function processYouTubeVideoWithRetry(
  url: string,
  options: YouTubeProcessingOptions = {}
): Promise<YouTubeProcessingResult> {
  const maxRetries = options.maxRetries ?? 3;
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await processYouTubeVideo(url, options);
    } catch (error: any) {
      lastError = error;
      logger.warn(`YouTube processing attempt ${attempt} failed`, { url, error: error.message });

      if (attempt < maxRetries) {
        // Exponential backoff: 2s, 4s, 8s
        const delay = Math.pow(2, attempt) * 1000;
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }

  throw lastError || new Error('YouTube processing failed after retries');
}
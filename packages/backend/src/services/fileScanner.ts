import { createLogger } from '../utils/logger.js';
import crypto from 'crypto';

const logger = createLogger('file-scanner');

/**
 * File content scanner for security validation
 * Checks for malicious content and validates file integrity
 */

export interface ScanResult {
  safe: boolean;
  threats: string[];
  warnings: string[];
  recommendations: string[];
  fileHash: string;
  size: number;
  type: string;
}

// MIME type signatures for common file types
const FILE_SIGNATURES: Record<string, string[]> = {
  'application/pdf': ['%PDF'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': [
    'PK\x03\x04', // ZIP-based
  ],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['PK\x03\x04'],
  'image/jpeg': ['\xFF\xD8\xFF'],
  'image/png': ['\x89PNG\r\n\x1a\n'],
  'image/webp': ['RIFF'],
  'text/plain': [], // Text files have no signature
  'text/markdown': [],
  'text/csv': [],
};

// Dangerous content patterns
const DANGEROUS_PATTERNS: RegExp[] = [
  /<script\b[^>]*>.*<\/script>/i,
  /javascript:/i,
  /vbscript:/i,
  /data:text\/html/i,
  /<iframe\b[^>]*>/i,
  /\bon\w+\s*=/i, // Event handlers
  /<%[=@]{0,1}.*%>/, // Server-side code
];

/**
 * Scan file content for security issues
 */
export async function scanFileContent(
  arrayBuffer: ArrayBuffer | Buffer,
  declaredMimeType: string,
  fileName: string
): Promise<ScanResult> {
  const buffer = Buffer.isBuffer(arrayBuffer) ? arrayBuffer : Buffer.from(arrayBuffer);
  const fileHash = crypto.createHash('sha256').update(buffer).digest('hex');
  const size = buffer.length;

  const threats: string[] = [];
  const warnings: string[] = [];
  const recommendations: string[] = [];

  // Validate file signature
  if (FILE_SIGNATURES[declaredMimeType]) {
    const validSignatures = FILE_SIGNATURES[declaredMimeType];
    if (validSignatures.length > 0) {
      const isValidSignature = validSignatures.some((sig) => {
        const sigBuffer = Buffer.from(sig, 'latin1');
        return buffer.slice(0, sigBuffer.length).equals(sigBuffer);
      });

      if (!isValidSignature) {
        threats.push('File signature does not match declared MIME type');
      }
    }
  }

  // Check for embedded scripts in text-based files
  if (declaredMimeType.startsWith('text/') || declaredMimeType === 'text/markdown') {
    const content = buffer.toString('utf-8', 0, Math.min(1024, size));

    for (const pattern of DANGEROUS_PATTERNS) {
      if (pattern.test(content)) {
        threats.push(`Potentially dangerous content pattern detected: ${pattern.source}`);
      }
    }
  }

  // Check for embedded images in PDFs or documents (basic check)
  if (declaredMimeType === 'application/pdf') {
    // Look for embedded executable content patterns
    if (buffer.includes(Buffer.from('/JS ')) || buffer.includes(Buffer.from('/JavaScript '))) {
      warnings.push('PDF contains JavaScript - may execute when opened');
      recommendations.push('Scan PDF with proper PDF reader security features');
    }

    if (buffer.includes(Buffer.from('/Launch ')) || buffer.includes(Buffer.from('/EmbeddedFile '))) {
      warnings.push('PDF contains launch actions or embedded files');
      recommendations.push('Review PDF content before opening');
    }
  }

  // Check file extension vs MIME type
  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  const extToMimeType: Record<string, string[]> = {
    'pdf': ['application/pdf'],
    'doc': ['application/msword'],
    'docx': ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    'xls': ['application/vnd.ms-excel'],
    'xlsx': ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    'png': ['image/png'],
    'jpg': ['image/jpeg', 'image/pjpeg'],
    'jpeg': ['image/jpeg'],
    'webp': ['image/webp'],
    'txt': ['text/plain'],
    'md': ['text/markdown'],
    'csv': ['text/csv'],
  };

  if (extToMimeType[ext] && !extToMimeType[ext].includes(declaredMimeType)) {
    warnings.push(`File extension "${ext}" does not match MIME type "${declaredMimeType}"`);
  }

  // Size warnings
  if (size > 50 * 1024 * 1024) { // 50MB
    warnings.push(`Large file (${(size / 1024 / 1024).toFixed(1)} MB) - may affect performance`);
  }

  if (size === 0) {
    threats.push('Empty file detected');
  }

  // Check for suspicious double extensions
  const suspiciousExtensions = ['exe', 'bat', 'cmd', 'sh', 'ps1', 'vbs', 'js'];
  const extensions = fileName.toLowerCase().split('.').filter((e, i) => i > 0);
  if (extensions.some((e) => suspiciousExtensions.includes(e))) {
    threats.push(`Suspicious file extension detected: .${extensions.find((e) => suspiciousExtensions.includes(e))}`);
  }

  return {
    safe: threats.length === 0,
    threats,
    warnings,
    recommendations,
    fileHash,
    size,
    type: declaredMimeType,
  };
}

/**
 * Get first N bytes of a buffer
 */
export function getFirstBytes(buffer: Buffer, n: number): Buffer {
  return buffer.slice(0, n);
}

/**
 * Check if file was already processed (deduplication)
 */
export async function checkDuplicate(hash: string): Promise<boolean> {
  // This would check against a database of file hashes
  // For now, just return false (not a duplicate)
  logger.debug('Checking for duplicate files', { hash });
  return false;
}

/**
 * Validate file name (prevent directory traversal, etc.)
 */
export function validateFileName(fileName: string): { valid: boolean; error?: string } {
  // Check for path traversal
  if (fileName.includes('..') || fileName.includes('/') || fileName.includes('\\')) {
    return { valid: false, error: 'Invalid file name: path characters not allowed' };
  }

  // Check for null bytes
  if (fileName.includes('\x00')) {
    return { valid: false, error: 'Invalid file name: null bytes not allowed' };
  }

  // Check for hidden files
  if (fileName.startsWith('.')) {
    return { valid: false, error: 'Hidden files not allowed' };
  }

  // Check length
  if (fileName.length > 255) {
    return { valid: false, error: 'File name too long (max 255 characters)' };
  }

  return { valid: true };
}

/**
 * Get file extension with proper handling of compound extensions
 */
export function getFileTypeExtension(fileName: string): string {
  const parts = fileName.toLowerCase().split('.');
  if (parts.length < 2) return 'unknown';

  const extension = parts[parts.length - 1];

  // Handle compound extensions
  if (parts.length >= 3) {
    const compound = parts.slice(-2).join('.');
    if (['tar.gz', 'tar.bz2', 'tar.xz'].includes(compound)) {
      return compound;
    }
  }

  return extension;
}

/**
 * Extract metadata from document files
 */
export async function extractDocumentMetadata(
  filePath: string,
  mimeType: string
): Promise<Record<string, any>> {
  const metadata: Record<string, any> = {};

  try {
    const stats = await import('fs').then(fs => fs.promises.stat(filePath));
    metadata.fileSize = stats.size;
    metadata.lastModified = stats.mtime.toISOString();
  } catch (e) {
    logger.warn('Failed to extract file metadata', { error: (e as any).message });
  }

  // Additional metadata based on file type
  switch (mimeType) {
    case 'application/pdf':
      // Would extract PDF metadata using pdf-parse or similar
      break;
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
      // Would extract DOCX metadata
      break;
    case 'image/jpeg':
    case 'image/png':
    case 'image/webp':
      // Would extract image dimensions using sharp or similar
      break;
  }

  return metadata;
}
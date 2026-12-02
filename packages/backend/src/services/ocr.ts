import { createLogger } from '../utils/logger.js';
import { exec } from 'child_process';
import { promisify } from 'util';
import { promises as fs } from 'fs';
import path from 'path';

const logger = createLogger('ocr');
const execAsync = promisify(exec);

/**
 * OCR processing service for scanned PDFs, images, and documents
 * Supports Tesseract OCR and pdf2image for PDF-to-image conversion
 */

export interface OcrResult {
  text: string;
  pages: Array<{
    pageNumber: number;
    text: string;
    confidence?: number;
    width?: number;
    height?: number;
  }>;
  metadata: {
    processingTime: number;
    languages: string[];
    wordConfidence?: number;
  };
}

/**
 * Check if Tesseract OCR is available on the system
 */
export async function checkOcrAvailability(): Promise<boolean> {
  try {
    const { stdout } = await execAsync('tesseract --version');
    return stdout.includes('tesseract');
  } catch {
    logger.warn('Tesseract OCR not available - OCR functionality will be limited');
    return false;
  }
}

/**
 * Process an image file with OCR
 */
export async function ocrImage(
  imagePath: string,
  options: {
    language?: string;
    dpi?: number;
  } = {}
): Promise<OcrResult> {
  const startTime = Date.now();
  const ocrAvailable = await checkOcrAvailability();

  if (!ocrAvailable) {
    logger.warn('OCR not available, returning empty result');
    return {
      text: '',
      pages: [],
      metadata: {
        processingTime: Date.now() - startTime,
        languages: [],
      },
    };
  }

  const language = options.language || 'eng';
  const dpi = options.dpi || 300;

  try {
    // Run Tesseract OCR
    const { stdout } = await execAsync(
      `tesseract "${imagePath}" stdout -l ${language} --oem 1 --psm 3 --dpi ${dpi}`
    );

    const text = stdout.trim();
    const confidence = await getImageConfidence(imagePath);

    return {
      text,
      pages: [
        {
          pageNumber: 1,
          text,
          confidence,
        },
      ],
      metadata: {
        processingTime: Date.now() - startTime,
        languages: [language],
        wordConfidence: confidence,
      },
    };
  } catch (error: any) {
    logger.error('OCR failed for image', { error: error.message });
    throw new Error(`OCR processing failed: ${error.message}`);
  }
}

/**
 * Process a PDF file - extract images and OCR each page
 */
export async function ocrPdf(
  pdfPath: string,
  options: {
    language?: string;
    dpi?: number;
    maxPages?: number;
  } = {}
): Promise<OcrResult> {
  const startTime = Date.now();
  const ocrAvailable = await checkOcrAvailability();

  if (!ocrAvailable) {
    logger.warn('OCR not available for PDF processing');
    return {
      text: '',
      pages: [],
      metadata: {
        processingTime: Date.now() - startTime,
        languages: [],
      },
    };
  }

  const language = options.language || 'eng';
  const dpi = options.dpi || 300;
  const maxPages = options.maxPages || 50;

  // Create temp directory for page images
  const tempDir = path.join('/tmp', `pdf_ocr_${Date.now()}`);
  await fs.mkdir(tempDir, { recursive: true });

  try {
    // Convert PDF to images using pdf2image or ImageMagick
    // First try to convert with pdftoppm
    await execAsync(`mkdir -p "${tempDir}/pages"`);

    const convertCmd = process.env.OCR_PDF2IMAGE
      ? `python3 -c "from pdf2image import convert_from_path; from PIL import Image; import sys; pages = convert_from_path('${pdfPath}', dpi=${dpi}); [p.save('${tempDir}/pages/page_%d.png', 'PNG') for p in pages]"`
      : `pdftoppm -png -r ${dpi} "${pdfPath}" "${tempDir}/pages/page"`;

    await execAsync(convertCmd);

    // Get list of generated images
    const files = await fs.readdir(path.join(tempDir, 'pages'));
    const imageFiles = files
      .filter((f) => f.match(/page_\d+\.png$/))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .slice(0, maxPages);

    const pages: OcrResult['pages'] = [];
    const allText: string[] = [];

    // OCR each page
    for (const file of imageFiles) {
      const imagePath = path.join(tempDir, 'pages', file);
      const pageNumber = parseInt(file.match(/page_(\d+)\.png/)?.[1] || '1');

      try {
        const pageOcr = await ocrImage(imagePath, { language, dpi });
        pages.push({
          pageNumber,
          text: pageOcr.text,
          confidence: pageOcr.metadata.wordConfidence,
        });
        allText.push(pageOcr.text);
      } catch (pageError: any) {
        logger.warn(`OCR failed for page ${pageNumber}`, { error: pageError.message });
        pages.push({
          pageNumber,
          text: '',
        });
      }
    }

    // Clean up temp files
    await execAsync(`rm -rf "${tempDir}"`);

    return {
      text: allText.join('\n\n--- Page ---\n\n'),
      pages,
      metadata: {
        processingTime: Date.now() - startTime,
        languages: [language],
      },
    };
  } catch (error: any) {
    // Clean up on error
    try {
      await execAsync(`rm -rf "${tempDir}"`);
    } catch {}

    logger.error('PDF OCR failed', { error: error.message });
    throw new Error(`PDF OCR processing failed: ${error.message}`);
  }
}

/**
 * Get confidence score from image metadata using ImageMagick
 */
async function getImageConfidence(imagePath: string): Promise<number | undefined> {
  try {
    const { stdout } = await execAsync(`identify -format "%[mean]" "${imagePath}"`);
    const mean = parseFloat(stdout.trim());
    // Convert to approximate confidence (0-100)
    return Math.round((mean / 65535) * 100);
  } catch {
    return undefined;
  }
}

/**
 * Extract metadata from an image file
 */
export async function extractImageMetadata(imagePath: string): Promise<{
  width: number;
  height: number;
  format: string;
  colorspace: string;
}> {
  try {
    const { stdout } = await execAsync(`identify -format "%w|%h|%m|%[colorspace]" "${imagePath}"`);
    const [width, height, format, colorspace] = stdout.trim().split('|');

    return {
      width: parseInt(width, 10),
      height: parseInt(height, 10),
      format,
      colorspace,
    };
  } catch (error: any) {
    logger.warn('Failed to extract image metadata', { error: error.message });
    return {
      width: 0,
      height: 0,
      format: 'unknown',
      colorspace: 'unknown',
    };
  }
}

/**
 * Process document with OCR if needed
 * Documents with extraction_status 'needs_ocr' will be processed
 */
export async function processDocumentWithOcr(
  text: string,
  mimeType: string,
  filePath: string
): Promise<OcrResult> {
  // If we already have text, return it
  if (text && text.trim().length > 0) {
    return {
      text,
      pages: [
        {
          pageNumber: 1,
          text,
        },
      ],
      metadata: {
        processingTime: 0,
        languages: ['auto'],
      },
    };
  }

  // Process based on file type
  if (mimeType === 'application/pdf') {
    return ocrPdf(filePath);
  }

  if (mimeType.startsWith('image/')) {
    return ocrImage(filePath);
  }

  // Default fallback
  return {
    text: '',
    pages: [],
    metadata: {
      processingTime: 0,
      languages: [],
    },
  };
}
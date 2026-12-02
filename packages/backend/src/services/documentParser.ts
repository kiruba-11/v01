import { promises as fs } from 'fs';
import path from 'path';
import { createLogger } from '../utils/logger.js';
import { ocrPdf, ocrImage, processDocumentWithOcr, checkOcrAvailability } from './ocr.js';

const logger = createLogger('documentParser');

export interface ParsedDocument {
  text: string;
  pages: Array<{
    pageNumber: number;
    text: string;
    tables?: any[];
    images?: number;
  }>;
  metadata: Record<string, any>;
  extractionMethod: 'pdf-parse' | 'pdf-parse+ocr' | 'ocr' | 'mammoth' | 'text' | 'xlsx' | 'image-ocr';
  warnings: string[];
}

export interface ParsedPage {
  pageNumber: number;
  text: string;
  tables?: ExtractedTable[];
  images?: ExtractedImage[];
}

export interface ExtractedTable {
  headers: string[];
  rows: string[][];
  pageNumber: number;
  bbox?: { x0: number; y0: number; x1: number; y1: number };
}

export interface ExtractedImage {
  pageNumber: number;
  index: number;
  width?: number;
  height?: number;
  ocrText?: string;
}

export async function parseDocument(
  filePath: string,
  mimeType: string,
  options: {
    enableOcr?: boolean;
    ocrLanguage?: string;
    maxPages?: number;
    extractTables?: boolean;
  } = {}
): Promise<ParsedDocument> {
  const {
    enableOcr = true,
    ocrLanguage = 'eng',
    maxPages = 100,
    extractTables = true,
  } = options;

  const warnings: string[] = [];
  let result: ParsedDocument;

  try {
    switch (mimeType) {
      case 'application/pdf':
        result = await parsePDF(filePath, { enableOcr, ocrLanguage, maxPages, extractTables, warnings });
        break;
      case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
        result = await parseDOCX(filePath, { extractTables, warnings });
        break;
      case 'text/plain':
      case 'text/markdown':
        result = await parseText(filePath, warnings);
        break;
      case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
      case 'text/csv':
        result = await parseSpreadsheet(filePath, { extractTables, warnings });
        break;
      case 'image/jpeg':
      case 'image/png':
      case 'image/webp':
        result = await parseImage(filePath, { enableOcr, ocrLanguage, warnings });
        break;
      default:
        throw new Error(`Unsupported mime type: ${mimeType}`);
    }
  } catch (error: any) {
    logger.error('Document parsing error', { filePath, mimeType, error: error.message });
    throw error;
  }

  return result;
}

async function parsePDF(
  filePath: string,
  options: {
    enableOcr: boolean;
    ocrLanguage: string;
    maxPages: number;
    extractTables: boolean;
    warnings: string[];
  }
): Promise<ParsedDocument> {
  const { enableOcr, ocrLanguage, maxPages, extractTables, warnings } = options;

  // Dynamic import to handle optional dependencies
  const pdfParse = (await import('pdf-parse')).default;
  const fileBuffer = await fs.readFile(filePath);

  // First attempt: standard pdf-parse
  // Older pdf.js reads the backing allocation when supplied a pooled Buffer.
  const pdfData = fileBuffer.byteOffset === 0 && fileBuffer.byteLength === fileBuffer.buffer.byteLength
    ? fileBuffer
    : Buffer.from(Uint8Array.from(fileBuffer).buffer);
  const pdf = await pdfParse(pdfData);
  const text = pdf.text;
  const pageCount = pdf.numpages;

  // Check if text extraction was successful (has meaningful content)
  const hasMeaningfulText = text && text.trim().length > 100;
  const isScanned = !hasMeaningfulText && pageCount > 0;

  let pages: Array<{ pageNumber: number; text: string; tables?: any[]; images?: number }> = [];
  let extractionMethod: ParsedDocument['extractionMethod'] = 'pdf-parse';
  let finalText = text;

  // Try to extract page-by-page content
  try {
    // pdf-parse doesn't easily give per-page text, but we can approximate
    // by splitting on form feeds or estimating
    const textPerPage = estimateTextPerPage(text, pageCount);
    pages = textPerPage.map((pageText, i) => ({
      pageNumber: i + 1,
      text: pageText,
      tables: [],
      images: 0,
    }));
  } catch {
    // Fallback: single page
    pages = [{ pageNumber: 1, text, tables: [], images: 0 }];
  }

  // If PDF appears to be scanned/image-based and OCR is enabled
  if (isScanned && enableOcr) {
    warnings.push('PDF appears to be scanned/image-based; attempting OCR');
    const ocrAvailable = await checkOcrAvailability();

    if (ocrAvailable) {
      try {
        const ocrResult = await ocrPdf(filePath, {
          language: ocrLanguage,
          maxPages,
        });

        if (ocrResult.text.trim().length > text.trim().length) {
          finalText = ocrResult.text;
          extractionMethod = 'pdf-parse+ocr';
          warnings.push('OCR extracted more text than standard parsing; using OCR result');

          // Update pages with OCR results
          pages = ocrResult.pages.map(p => ({
            pageNumber: p.pageNumber,
            text: p.text,
            tables: [],
            images: 0,
          }));
        } else {
          warnings.push('OCR did not improve text extraction; using standard result');
        }
      } catch (ocrErr: any) {
        warnings.push(`OCR failed: ${ocrErr.message}`);
      }
    } else {
      warnings.push('OCR not available (tesseract not installed)');
    }
  }

  // Extract tables if enabled (using pdf-parse's limited table detection)
  if (extractTables && hasMeaningfulText) {
    const tables = extractTablesFromText(text);
    if (tables.length > 0) {
      // Distribute tables to pages
      for (const table of tables) {
        const pageIdx = Math.min(table.pageNumber - 1, pages.length - 1);
        if (pageIdx >= 0) {
          pages[pageIdx].tables = pages[pageIdx].tables || [];
          pages[pageIdx].tables!.push(table);
        }
      }
    }
  }

  return {
    text: finalText,
    pages,
    metadata: {
      pages: pageCount,
      title: pdf.info?.Title || 'Untitled',
      author: pdf.info?.Author || 'Unknown',
      creationDate: pdf.info?.CreationDate,
      producer: pdf.info?.Producer,
      creator: pdf.info?.Creator,
      isScanned,
      extractionMethod,
    },
    extractionMethod,
    warnings,
  };
}

async function parseDOCX(
  filePath: string,
  options: { extractTables: boolean; warnings: string[] }
): Promise<ParsedDocument> {
  const { extractTables, warnings } = options;

  // Dynamic import to handle optional dependencies
  const mammothModule = await import('mammoth');
  const mammoth = mammothModule.default;
  const fileBuffer = await fs.readFile(filePath);

  // Extract raw text
  const result = await mammoth.extractRawText({ buffer: fileBuffer });
  const text = result.value;

  // Extract with formatting to get tables
  let tables: ExtractedTable[] = [];
  if (extractTables) {
    try {
      // Type assertion to access convertToHtml
      const mammothWithHtml = mammoth as any;
      const htmlResult = await mammothWithHtml.convertToHtml({ buffer: fileBuffer });
      tables = extractTablesFromHtml(htmlResult.value);
    } catch (err: any) {
      warnings.push(`Table extraction from DOCX failed: ${err.message}`);
    }
  }

  // Handle mammoth warnings
  if (result.messages && result.messages.length > 0) {
    for (const msg of result.messages) {
      warnings.push(`DOCX: ${msg.message}`);
    }
  }

  // Estimate pages (rough: ~3000 chars per page)
  const estimatedPages = Math.max(1, Math.ceil(text.length / 3000));
  const pages = splitTextIntoPages(text, estimatedPages).map((pageText, i) => ({
    pageNumber: i + 1,
    text: pageText,
    tables: tables.filter(t => t.pageNumber === i + 1),
    images: 0,
  }));

  return {
    text,
    pages,
    metadata: {
      format: 'docx',
      estimatedPages,
      tablesCount: tables.length,
    },
    extractionMethod: 'mammoth',
    warnings,
  };
}

async function parseText(
  filePath: string,
  warnings: string[]
): Promise<ParsedDocument> {
  const text = await fs.readFile(filePath, 'utf-8');
  const isMarkdown = path.extname(filePath).toLowerCase() === '.md';

  const estimatedPages = Math.max(1, Math.ceil(text.length / 3000));
  const pages = splitTextIntoPages(text, estimatedPages).map((pageText, i) => ({
    pageNumber: i + 1,
    text: pageText,
    tables: [],
    images: 0,
  }));

  return {
    text,
    pages,
    metadata: {
      format: isMarkdown ? 'markdown' : 'text',
      estimatedPages,
    },
    extractionMethod: isMarkdown ? 'text' : 'text',
    warnings,
  };
}

async function parseSpreadsheet(
  filePath: string,
  options: { extractTables: boolean; warnings: string[] }
): Promise<ParsedDocument> {
  const { extractTables, warnings } = options;

  // Dynamic import to handle optional dependencies
  const xlsx = (await import('xlsx')).default;
  const workbook = xlsx.readFile(filePath);

  let text = '';
  const allTables: ExtractedTable[] = [];
  const sheets: Record<string, any> = {};

  for (const sheetName of workbook.SheetNames) {
    const worksheet = workbook.Sheets[sheetName];
    const csvText = xlsx.utils.sheet_to_csv(worksheet);
    text += `Sheet: ${sheetName}\n${csvText}\n\n`;
    sheets[sheetName] = xlsx.utils.sheet_to_json(worksheet);

    if (extractTables) {
      const table = extractTableFromSheet(worksheet, sheetName);
      if (table) allTables.push(table);
    }
  }

  const pages = workbook.SheetNames.map((sheetName, i) => {
    const worksheet = workbook.Sheets[sheetName];
    const csvText = xlsx.utils.sheet_to_csv(worksheet);
    return {
      pageNumber: i + 1,
      text: `Sheet: ${sheetName}\n${csvText}`,
      tables: allTables.filter(t => t.pageNumber === i + 1),
      images: 0,
    };
  });

  return {
    text,
    pages,
    metadata: {
      format: 'spreadsheet',
      sheets: workbook.SheetNames,
      sheetData: sheets,
      tablesCount: allTables.length,
    },
    extractionMethod: 'xlsx',
    warnings,
  };
}

async function parseImage(
  filePath: string,
  options: { enableOcr: boolean; ocrLanguage: string; warnings: string[] }
): Promise<ParsedDocument> {
  const { enableOcr, ocrLanguage, warnings } = options;

  if (enableOcr) {
    const ocrAvailable = await checkOcrAvailability();

    if (ocrAvailable) {
      try {
        const ocrResult = await ocrImage(filePath, { language: ocrLanguage });

        return {
          text: ocrResult.text,
          pages: ocrResult.pages.map(p => ({
            pageNumber: p.pageNumber,
            text: p.text,
            tables: [],
            images: 1,
          })),
          metadata: {
            format: 'image',
            ocr: true,
            language: ocrLanguage,
            confidence: ocrResult.metadata.wordConfidence,
            ...ocrResult.metadata,
          },
          extractionMethod: 'image-ocr',
          warnings,
        };
      } catch (err: any) {
        warnings.push(`OCR failed: ${err.message}`);
      }
    } else {
      warnings.push('OCR not available (tesseract not installed)');
    }
  }

  // Fallback: return filename only
  return {
    text: path.basename(filePath),
    pages: [{
      pageNumber: 1,
      text: path.basename(filePath),
      tables: [],
      images: 1,
    }],
    metadata: {
      format: 'image',
      ocr: false,
      note: 'Full OCR support requires tesseract installation',
    },
    extractionMethod: 'image-ocr',
    warnings,
  };
}

// Helper functions

function estimateTextPerPage(text: string, pageCount: number): string[] {
  if (pageCount <= 1) return [text];

  // Split on form feed characters if present
  const formFeedSplit = text.split('\f');
  if (formFeedSplit.length === pageCount) {
    return formFeedSplit;
  }

  // Otherwise, distribute evenly
  const charsPerPage = Math.ceil(text.length / pageCount);
  const pages: string[] = [];
  for (let i = 0; i < pageCount; i++) {
    pages.push(text.slice(i * charsPerPage, (i + 1) * charsPerPage));
  }
  return pages;
}

function splitTextIntoPages(text: string, pageCount: number): string[] {
  const charsPerPage = Math.ceil(text.length / pageCount);
  const pages: string[] = [];
  for (let i = 0; i < pageCount; i++) {
    pages.push(text.slice(i * charsPerPage, (i + 1) * charsPerPage));
  }
  return pages;
}

function extractTablesFromText(text: string): ExtractedTable[] {
  // Simple heuristic: look for table-like structures (aligned columns)
  const tables: ExtractedTable[] = [];
  const lines = text.split('\n');

  let inTable = false;
  let tableLines: string[] = [];
  let tableStartLine = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const hasTablePattern = /\|.+\|/.test(line) || /\t.+\t/.test(line) || /\s{3,}/.test(line);

    if (hasTablePattern && line.trim().length > 0) {
      if (!inTable) {
        inTable = true;
        tableStartLine = i;
      }
      tableLines.push(line);
    } else if (inTable) {
      // End of table
      if (tableLines.length >= 2) {
        const table = parseTableLines(tableLines, tableStartLine);
        if (table) tables.push(table);
      }
      inTable = false;
      tableLines = [];
    }
  }

  // Handle table at end of text
  if (inTable && tableLines.length >= 2) {
    const table = parseTableLines(tableLines, tableStartLine);
    if (table) tables.push(table);
  }

  return tables;
}

function parseTableLines(lines: string[], startLine: number): ExtractedTable | null {
  // Try pipe-separated first
  if (lines[0].includes('|')) {
    const headers = lines[0].split('|').map(h => h.trim()).filter(h => h);
    const rows = lines.slice(1).map(line =>
      line.split('|').map(c => c.trim()).filter(c => c)
    ).filter(row => row.length === headers.length);

    if (headers.length > 0 && rows.length > 0) {
      return {
        headers,
        rows,
        pageNumber: Math.floor(startLine / 50) + 1, // Rough estimate
      };
    }
  }

  // Try tab-separated
  if (lines[0].includes('\t')) {
    const headers = lines[0].split('\t').map(h => h.trim());
    const rows = lines.slice(1).map(line => line.split('\t').map(c => c.trim()));

    if (headers.length > 0 && rows.length > 0) {
      return {
        headers,
        rows,
        pageNumber: Math.floor(startLine / 50) + 1,
      };
    }
  }

  return null;
}

function extractTablesFromHtml(html: string): ExtractedTable[] {
  const tables: ExtractedTable[] = [];

  // Simple regex-based table extraction from HTML
  const tableRegex = /<table[^>]*>([\s\S]*?)<\/table>/gi;
  let match;
  let tableIndex = 0;

  while ((match = tableRegex.exec(html)) !== null) {
    const tableHtml = match[1];
    const table = parseHtmlTable(tableHtml, tableIndex + 1);
    if (table) tables.push(table);
    tableIndex++;
  }

  return tables;
}

function parseHtmlTable(html: string, pageNumber: number): ExtractedTable | null {
  const headers: string[] = [];
  const rows: string[][] = [];

  // Extract headers
  const headerMatches = html.match(/<th[^>]*>([\s\S]*?)<\/th>/gi);
  if (headerMatches) {
    for (const h of headerMatches) {
      headers.push(h.replace(/<[^>]+>/g, '').trim());
    }
  }

  // Extract rows
  const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch;
  while ((rowMatch = rowRegex.exec(html)) !== null) {
    const rowHtml = rowMatch[1];
    const cells = rowHtml.match(/<td[^>]*>([\s\S]*?)<\/td>/gi);
    if (cells) {
      const row = cells.map(c => c.replace(/<[^>]+>/g, '').trim());
      if (row.length > 0 && (headers.length === 0 || row.length === headers.length)) {
        rows.push(row);
      }
    }
  }

  if (headers.length > 0 && rows.length > 0) {
    return { headers, rows, pageNumber };
  }

  // If no headers, use first row as headers
  if (rows.length > 1) {
    return { headers: rows[0], rows: rows.slice(1), pageNumber };
  }

  return null;
}

function extractTableFromSheet(worksheet: any, sheetName: string): ExtractedTable | null {
  const range = worksheet['!ref'];
  if (!range) return null;

  const headers: string[] = [];
  const rows: string[][] = [];

  // This is a simplified extraction
  // In practice, you'd iterate through the range
  return null;
}
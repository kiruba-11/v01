/**
 * Retrieval Quality Tests
 * Tests for Precision@K, Recall@K, MRR, and Citation Accuracy
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { getPool } from '../db/init.js';
import { searchRelevantChunks, searchVectorChunks, searchKeywordChunks, rerankChunks, SearchResult } from '../services/rag.js';
import { v4 as uuidv4 } from 'uuid';
import { seedRagTestNotebook } from './fixtures/ragTestNotebook.js';
import type { PoolClient } from 'pg';
import fs from 'fs';
import path from 'path';

const logger = createLogger('retrieval-test');

// Test data
const TEST_NOTEBOOK_ID = uuidv4();
const TEST_SOURCE_ID = uuidv4();
let client: PoolClient;

function createLogger(name: string) {
  return {
    info: (msg: string, meta?: any) => console.log(`[${name}] ${msg}`, meta || ''),
    warn: (msg: string, meta?: any) => console.warn(`[${name}] ${msg}`, meta || ''),
    error: (msg: string, meta?: any) => console.error(`[${name}] ${msg}`, meta || ''),
    debug: (msg: string, meta?: any) => console.debug(`[${name}] ${msg}`, meta || ''),
  };
}

interface TestCase {
  id: string;
  query: string;
  expectedRelevantDocs: string[];
  expectedTopK: number;
  category: string;
}

interface QATestCase {
  id: string;
  question: string;
  expectedAnswer: string;
  expectedCitations: string[];
  category: string;
}

let testCases: TestCase[] = [];
let qaTestCases: QATestCase[] = [];

beforeAll(async () => {
  // Load test fixtures
  const fixturesPath = path.join(__dirname, 'fixtures');
  const qaPath = path.join(fixturesPath, 'qa-test-cases.json');

  if (fs.existsSync(qaPath)) {
    const data = JSON.parse(fs.readFileSync(qaPath, 'utf-8'));
    testCases = data.retrievalTestCases || [];
    qaTestCases = data.testCases || [];
  }

  // Initialize database
  const docContent = fs.readFileSync(path.join(fixturesPath, 'sample-technical-doc.md'), 'utf-8');
  client = await getPool().connect();
  await client.query('BEGIN');
  await seedRagTestNotebook(client, TEST_NOTEBOOK_ID, TEST_SOURCE_ID, docContent);
});

afterAll(async () => {
  if (!client) return;
  try {
    await client.query('ROLLBACK');
  } finally {
    client.release();
  }
});

describe('Retrieval Quality Metrics', () => {
  describe('Precision@K', () => {
    it('should achieve high Precision@1', async () => {
      const results = await runPrecisionTest(1);
      expect(results.averagePrecision).toBeGreaterThan(0.5);
    });

    it('should achieve reasonable Precision@3', async () => {
      const results = await runPrecisionTest(3);
      expect(results.averagePrecision).toBeGreaterThan(0.3);
    });

    it('should achieve reasonable Precision@5', async () => {
      const results = await runPrecisionTest(5);
      expect(results.averagePrecision).toBeGreaterThan(0.2);
    });

    it('should achieve reasonable Precision@10', async () => {
      const results = await runPrecisionTest(10);
      expect(results.averagePrecision).toBeGreaterThan(0.15);
    });
  });

  describe('Recall@K', () => {
    it('should achieve reasonable Recall@1', async () => {
      const results = await runRecallTest(1);
      expect(results.averageRecall).toBeGreaterThan(0.1);
    });

    it('should achieve reasonable Recall@3', async () => {
      const results = await runRecallTest(3);
      expect(results.averageRecall).toBeGreaterThan(0.25);
    });

    it('should achieve reasonable Recall@5', async () => {
      const results = await runRecallTest(5);
      expect(results.averageRecall).toBeGreaterThan(0.4);
    });

    it('should achieve reasonable Recall@10', async () => {
      const results = await runRecallTest(10);
      expect(results.averageRecall).toBeGreaterThan(0.6);
    });
  });

  describe('MRR (Mean Reciprocal Rank)', () => {
    it('should achieve MRR > 0.5', async () => {
      const mrr = await calculateMRR();
      expect(mrr).toBeGreaterThan(0.5);
    });
  });

  describe('Citation Accuracy', () => {
    it('should return relevant citations for queries', async () => {
      for (const tc of testCases.slice(0, 3)) {
        const results = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, tc.query, tc.expectedTopK);

        // Check that at least one result is from expected source
        const hasExpectedSource = results.some(r =>
          tc.expectedRelevantDocs.some(doc => r.file_name?.includes(doc))
        );

        expect(hasExpectedSource).toBe(true);
      }
    });

    it('should rank relevant documents higher', async () => {
      const query = 'SourcePilot architecture layers';
      const results = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, query, 10);

      // First result should be highly relevant
      expect(results[0]?.similarity).toBeGreaterThan(0.5);
      expect(results[0]?.content.toLowerCase()).toContain('architecture');
    });
  });

  describe('Hybrid Search Quality', () => {
    it('should combine vector and keyword search effectively', async () => {
      const query = 'RAG pipeline chunking embedding';

      const vectorResults = await searchVectorChunks(client, TEST_NOTEBOOK_ID, query, 5);
      const keywordResults = await searchKeywordChunks(client, TEST_NOTEBOOK_ID, query, 5);
      const hybridResults = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, query, 5);

      // Hybrid should have results from both
      expect(hybridResults.length).toBeGreaterThan(0);

      // Reranked should improve precision
      const reranked = await rerankChunks(query, hybridResults, 5);
      expect(reranked[0]?.rerankScore).toBeGreaterThan(hybridResults[0]?.similarity || 0);
    });
  });
});

async function runPrecisionTest(k: number): Promise<{ averagePrecision: number; details: any[] }> {
  let totalPrecision = 0;
  const details: any[] = [];

  for (const tc of testCases) {
    const results = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, tc.query, k);
    const relevantCount = results.filter(r =>
      tc.expectedRelevantDocs.some(doc => r.file_name?.includes(doc))
    ).length;

    const precision = relevantCount / Math.min(k, results.length);
    totalPrecision += precision;

    details.push({
      query: tc.query,
      precision,
      relevantFound: relevantCount,
      totalReturned: results.length
    });
  }

  return { averagePrecision: totalPrecision / testCases.length, details };
}

async function runRecallTest(k: number): Promise<{ averageRecall: number; details: any[] }> {
  let totalRecall = 0;
  const details: any[] = [];

  for (const tc of testCases) {
    const results = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, tc.query, k);
    const relevantCount = results.filter(r =>
      tc.expectedRelevantDocs.some(doc => r.file_name?.includes(doc))
    ).length;

    // Assuming at least 1 relevant doc exists per query
    const recall = relevantCount / Math.max(1, tc.expectedRelevantDocs.length);
    totalRecall += recall;

    details.push({
      query: tc.query,
      recall,
      relevantFound: relevantCount,
      expectedRelevant: tc.expectedRelevantDocs.length
    });
  }

  return { averageRecall: totalRecall / testCases.length, details };
}

async function calculateMRR(): Promise<number> {
  let reciprocalRankSum = 0;

  for (const tc of testCases) {
    const results = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, tc.query, 10);

    const firstRelevantIndex = results.findIndex(r =>
      tc.expectedRelevantDocs.some(doc => r.file_name?.includes(doc))
    );

    if (firstRelevantIndex >= 0) {
      reciprocalRankSum += 1 / (firstRelevantIndex + 1);
    }
  }

  return reciprocalRankSum / testCases.length;
}

describe('Retrieval Performance Benchmarks', () => {
  it('should complete vector search within 500ms (p95)', async () => {
    const times: number[] = [];

    for (let i = 0; i < 20; i++) {
      const start = Date.now();
      await searchVectorChunks(client, TEST_NOTEBOOK_ID, 'test query', 10);
      times.push(Date.now() - start);
    }

    const p95 = percentile(times, 95);
    expect(p95).toBeLessThan(500);
  });

  it('should complete hybrid search within 800ms (p95)', async () => {
    const times: number[] = [];

    for (let i = 0; i < 20; i++) {
      const start = Date.now();
      await searchRelevantChunks(client, TEST_NOTEBOOK_ID, 'test query', 10);
      times.push(Date.now() - start);
    }

    const p95 = percentile(times, 95);
    expect(p95).toBeLessThan(800);
  });

  it('should complete reranking within 1000ms (p95)', async () => {
    const results = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, 'test query', 20);
    const times: number[] = [];

    for (let i = 0; i < 10; i++) {
      const start = Date.now();
      await rerankChunks('test query', results, 10);
      times.push(Date.now() - start);
    }

    const p95 = percentile(times, 95);
    expect(p95).toBeLessThan(1000);
  });
});

function percentile(arr: number[], p: number): number {
  const sorted = [...arr].sort((a, b) => a - b);
  const index = Math.ceil(p / 100 * sorted.length) - 1;
  return sorted[Math.max(0, index)];
}

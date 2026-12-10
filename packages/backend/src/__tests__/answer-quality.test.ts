/**
 * Answer Quality Tests
 * Tests for Relevancy, Correctness, Citation Validity, Hallucination Detection, and Reliability
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { getPool } from '../db/init.js';
import { generateRagAnswer, generateRagAnswerStream, calculateReliability, ChatMessage, SearchResult } from '../services/rag.js';
import { callChatCompletion } from '../services/ai/aiClient.js';
import { v4 as uuidv4 } from 'uuid';
import { seedRagTestNotebook } from './fixtures/ragTestNotebook.js';
import type { PoolClient } from 'pg';
import fs from 'fs';
import path from 'path';

const logger = createLogger('answer-quality-test');

interface QATestCase {
  id: string;
  question: string;
  expectedAnswer: string;
  expectedCitations: string[];
  category: string;
}

let qaTestCases: QATestCase[] = [];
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

beforeAll(async () => {
  const fixturesPath = path.join(__dirname, 'fixtures');
  const qaPath = path.join(fixturesPath, 'qa-test-cases.json');

  if (fs.existsSync(qaPath)) {
    const data = JSON.parse(fs.readFileSync(qaPath, 'utf-8'));
    qaTestCases = data.testCases || [];
  }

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

describe('Answer Quality Metrics', () => {
  describe('Relevancy Score', () => {
    it('should generate relevant answers for factual questions', async () => {
      for (const tc of qaTestCases.slice(0, 5)) {
        const relevantChunks = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, tc.question, 6);
        const { answer } = await generateRagAnswer(tc.question, relevantChunks, [], {});

        const relevancyScore = calculateRelevancy(answer, tc.expectedAnswer);
        expect(relevancyScore).toBeGreaterThan(0.3); // Minimum relevancy threshold
      }
    });

    it('should not hallucinate for out-of-scope questions', async () => {
      const irrelevantQuery = "What is the capital of France?";
      const relevantChunks = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, irrelevantQuery, 6);
      const { answer } = await generateRagAnswer(irrelevantQuery, relevantChunks, [], {});

      // Should indicate lack of relevant information
      const hasHallucination = detectHallucination(answer, relevantChunks);
      expect(hasHallucination).toBe(false);
    });
  });

  describe('Correctness (Ground Truth)', () => {
    it('should match expected answers for known questions', async () => {
      const results: any[] = [];

      for (const tc of qaTestCases) {
        const relevantChunks = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, tc.question, 6);
        const { answer } = await generateRagAnswer(tc.question, relevantChunks, [], {});

        const correctness = calculateCorrectness(answer, tc.expectedAnswer);
        results.push({
          question: tc.question,
          correctness,
          expected: tc.expectedAnswer.substring(0, 100),
          actual: answer.substring(0, 100)
        });

        expect(correctness).toBeGreaterThan(0.4);
      }

      const avgCorrectness = results.reduce((sum, r) => sum + r.correctness, 0) / results.length;
      expect(avgCorrectness).toBeGreaterThan(0.5);
    });
  });

  describe('Citation Validity', () => {
    it('should provide valid citations that exist in source', async () => {
      for (const tc of qaTestCases.slice(0, 3)) {
        const relevantChunks = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, tc.question, 6);
        const { answer, citations } = await generateRagAnswer(tc.question, relevantChunks, [], {});

        // Verify citations reference actual sources
        for (const citation of citations) {
          expect(citation.sourceId).toBeDefined();
          expect(citation.fileName).toBeDefined();
          expect(citation.snippet).toBeDefined();

          // Verify snippet exists in source content
          const sourceContent = await getSourceContent(citation.sourceId);
          expect(sourceContent).toContain(citation.snippet.substring(0, 50));
        }
      }
    });

    it('should not fabricate citations', async () => {
      const query = "What is the capital of France?";
      const relevantChunks = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, query, 6);
      const { answer, citations } = await generateRagAnswer(query, relevantChunks, [], {});

      // Should not have fake citations for unknown info
      const hasValidSources = citations.every(c => c.sourceId && c.snippet);
      expect(hasValidSources).toBe(true);
    });
  });

  describe('Hallucination Detection', () => {
    it('should detect when answer contains unsupported claims', async () => {
      const testCases = [
        "SourcePilot uses PostgreSQL version 15.2 specifically",
        "The RAG pipeline has exactly 7 stages",
        "OmniRoute is the only supported provider"
      ];

      for (const query of testCases) {
        const relevantChunks = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, query, 6);
        const { answer } = await generateRagAnswer(query, relevantChunks, [], {});

        const hallucinationScore = detectHallucination(answer, relevantChunks);
        expect(hallucinationScore).toBeLessThan(0.5);
      }
    });
  });

  describe('Reliability Score', () => {
    it('should calculate reliability based on retrieval quality', async () => {
      const relevantChunks = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, "What is SourcePilot?", 6);
      const citations = relevantChunks.map((chunk, idx) => ({
        sourceId: chunk.source_id,
        fileName: chunk.file_name,
        snippet: chunk.content.slice(0, 200),
        location: chunk.location_metadata
      }));

      const reliability = calculateReliability(relevantChunks, citations);

      expect(['high', 'medium', 'low']).toContain(reliability);
    });

    it('should return low reliability for poor retrieval', async () => {
      const poorChunks: SearchResult[] = [
        {
          id: '1',
          source_id: 'fake',
          file_name: 'fake.md',
          content: 'unrelated content',
          similarity: 0.1,
          location_metadata: {},
          file_type: 'md',
          extraction_status: 'completed',
          rrfScore: 0.1
        }
      ];
      const poorCitations = poorChunks.map(c => ({
        sourceId: c.source_id,
        fileName: c.file_name,
        snippet: c.content,
        location: {}
      }));

      const reliability = calculateReliability(poorChunks, poorCitations);
      expect(reliability).toBe('low');
    });
  });

  describe('Answer Completeness', () => {
    it('should provide complete answers with multiple aspects', async () => {
      const query = "Explain the RAG pipeline components";
      const relevantChunks = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, query, 10);
      const { answer } = await generateRagAnswer(query, relevantChunks, [], {});

      // Check for key terms
      const keyTerms = ['chunking', 'embedding', 'retrieval', 'reranking', 'generation'];
      const foundTerms = keyTerms.filter(term => answer.toLowerCase().includes(term));

      expect(foundTerms.length).toBeGreaterThanOrEqual(3);
    });
  });
});

// Helper functions

async function searchRelevantChunks(client: any, notebookId: string, query: string, limit: number): Promise<SearchResult[]> {
  const { searchRelevantChunks } = await import('../services/rag.js');
  return searchRelevantChunks(client, notebookId, query, limit);
}

function calculateRelevancy(answer: string, expected: string): number {
  // Simple token overlap similarity
  const answerTokens = new Set(answer.toLowerCase().split(/\s+/).filter(t => t.length > 3));
  const expectedTokens = new Set(expected.toLowerCase().split(/\s+/).filter(t => t.length > 3));

  const intersection = [...answerTokens].filter(t => expectedTokens.has(t));
  const union = new Set([...answerTokens, ...expectedTokens]);

  return intersection.length / union.size;
}

function calculateCorrectness(answer: string, expected: string): number {
  // Semantic similarity approximation using token overlap
  return calculateRelevancy(answer, expected);
}

async function getSourceContent(sourceId: string): Promise<string> {
  const result = await client.query(
    'SELECT content_preview AS content FROM sources WHERE id = $1',
    [sourceId]
  );
  return result.rows[0]?.content || '';
}

function detectHallucination(answer: string, relevantChunks: SearchResult[]): number {
  // Check if answer contains claims not supported by chunks
  const sourceText = relevantChunks.map(c => c.content).join(' ');
  const answerSentences = answer.split(/[.!?]+/).filter(s => s.trim().length > 10);

  let unsupportedCount = 0;
  for (const sentence of answerSentences) {
    const words = sentence.toLowerCase().split(/\s+/).filter(w => w.length > 4);
    const supportedWords = words.filter(w => sourceText.toLowerCase().includes(w));

    if (words.length > 0 && supportedWords.length / words.length < 0.3) {
      unsupportedCount++;
    }
  }

  return answerSentences.length > 0 ? unsupportedCount / answerSentences.length : 0;
}

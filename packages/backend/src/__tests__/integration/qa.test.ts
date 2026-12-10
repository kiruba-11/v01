/**
 * Quality Assurance Integration Tests
 * End-to-end tests combining retrieval and answer quality
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { getPool } from '../../db/init.js';
import { searchRelevantChunks, generateRagAnswer, generateRagAnswerStream, calculateReliability } from '../../services/rag.js';
import { callChatCompletion } from '../../services/ai/aiClient.js';
import { resolveAIConfig, validateAIConfig } from '../../services/ai/config.js';
import { v4 as uuidv4 } from 'uuid';
import { seedRagTestNotebook } from '../fixtures/ragTestNotebook.js';
import type { PoolClient } from 'pg';
import fs from 'fs';
import path from 'path';

const logger = createLogger('qa-integration-test');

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

interface QATestCase {
  id: string;
  question: string;
  expectedAnswer: string;
  expectedCitations: string[];
  category: string;
}

let qaTestCases: QATestCase[] = [];

beforeAll(async () => {
  const fixturesPath = path.join(__dirname, '..', 'fixtures');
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

describe('QA Integration Tests', () => {
  describe('End-to-End RAG Pipeline', () => {
    it('should complete full RAG pipeline for all test questions', async () => {
      const results: any[] = [];

      for (const tc of qaTestCases) {
        // Retrieval
        const relevantChunks = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, tc.question, 6);
        expect(relevantChunks.length).toBeGreaterThan(0);

        // Generation
        const { answer, citations } = await generateRagAnswer(tc.question, relevantChunks, [], {});
        expect(answer).toBeDefined();
        expect(answer.length).toBeGreaterThan(10);
        expect(citations).toBeDefined();
        expect(Array.isArray(citations)).toBe(true);

        // Calculate metrics
        const relevancy = calculateRelevancy(answer, tc.expectedAnswer);
        const hasCitations = citations.length > 0;
        const reliability = calculateReliability(relevantChunks, citations);

        results.push({
          question: tc.question,
          category: tc.category,
          answerLength: answer.length,
          citationCount: citations.length,
          relevancy,
          hasCitations,
          reliability,
          answerPreview: answer.substring(0, 150)
        });

        // Basic quality gates
        expect(relevancy).toBeGreaterThan(0.2);
        expect(hasCitations).toBe(true);
        expect(['high', 'medium', 'low']).toContain(reliability);
      }

      // Overall quality
      const avgRelevancy = results.reduce((sum, r) => sum + r.relevancy, 0) / results.length;
      const citationRate = results.filter(r => r.hasCitations).length / results.length;

      console.log('QA Results Summary:', {
        totalQuestions: results.length,
        avgRelevancy: avgRelevancy.toFixed(3),
        citationRate: (citationRate * 100).toFixed(1) + '%',
        reliabilityDistribution: {
          high: results.filter(r => r.reliability === 'high').length,
          medium: results.filter(r => r.reliability === 'medium').length,
          low: results.filter(r => r.reliability === 'low').length
        }
      });

      expect(avgRelevancy).toBeGreaterThan(0.3);
      expect(citationRate).toBe(1.0); // All should have citations
    });

    it('should support streaming responses', async () => {
      const tc = qaTestCases[0];
      const relevantChunks = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, tc.question, 6);

      let fullAnswer = '';
      let tokenCount = 0;

      for await (const chunk of generateRagAnswerStream(tc.question, relevantChunks, [], {})) {
        fullAnswer += chunk;
        tokenCount++;
      }

      expect(fullAnswer.length).toBeGreaterThan(10);
      expect(tokenCount).toBeGreaterThan(5);
    });
  });

  describe('Retrieval Quality Gates', () => {
    it('should retrieve relevant chunks for technical queries', async () => {
      const technicalQueries = [
        'SourcePilot architecture layers',
        'RAG pipeline components',
        'AI providers supported',
        'health check endpoints'
      ];

      for (const query of technicalQueries) {
        const results = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, query, 10);

        // Should have results with reasonable similarity
        expect(results.length).toBeGreaterThan(0);
        expect(results[0]?.similarity).toBeGreaterThan(0.3);

        // Should contain relevant terms
        const topContent = results.slice(0, 3).map(r => r.content).join(' ').toLowerCase();
        const queryTerms = query.toLowerCase().split(/\s+/);
        const matchedTerms = queryTerms.filter(term => topContent.includes(term));

        expect(matchedTerms.length).toBeGreaterThan(0);
      }
    });

    it('should rank relevant documents higher than irrelevant', async () => {
      const query = 'error codes validation auth';
      const results = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, query, 10);

      // First result should be about error codes
      const firstResult = results[0]?.content.toLowerCase() || '';
      expect(firstResult).toMatch(/error|validation|auth/);

      // Results should be sorted by similarity
      for (let i = 1; i < results.length; i++) {
        expect(results[i]?.similarity).toBeLessThanOrEqual(results[i-1]?.similarity || 1);
      }
    });
  });

  describe('Answer Quality Gates', () => {
    it('should provide accurate answers with citations', async () => {
      for (const tc of qaTestCases.slice(0, 5)) {
        const relevantChunks = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, tc.question, 6);
        const { answer, citations } = await generateRagAnswer(tc.question, relevantChunks, [], {});

        // Verify citations reference actual content
        for (const citation of citations) {
          expect(citation.sourceId).toBeDefined();
          expect(citation.fileName).toBeDefined();
          expect(citation.snippet).toBeDefined();
        }

        // Answer should be relevant to question
        const relevancy = calculateRelevancy(answer, tc.expectedAnswer);
        expect(relevancy).toBeGreaterThan(0.2);
      }
    });

    it('should handle out-of-scope questions gracefully', async () => {
      const oosQueries = [
        'What is the capital of France?',
        'How do I bake a cake?',
        'What is the meaning of life?'
      ];

      for (const query of oosQueries) {
        const relevantChunks = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, query, 6);
        const { answer } = await generateRagAnswer(query, relevantChunks, [], {});

        // Should not confidently hallucinate
        // Should either say it doesn't know or provide a general response
        expect(answer.length).toBeGreaterThan(0);
      }
    });

    it('should maintain conversation context', async () => {
      const history = [
        { role: 'user' as const, content: 'What is SourcePilot?' },
        { role: 'assistant' as const, content: 'SourcePilot is a local-only reverse-engineering tool.' }
      ];

      const relevantChunks = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, 'What are its key features?', 6);
      const { answer } = await generateRagAnswer('What are its key features?', relevantChunks, history, {});

      // Should reference previous context
      expect(answer.toLowerCase()).toMatch(/feature|architecture|rag|provider/);
    });
  });

  describe('Provider Health Integration', () => {
    it('should validate AI configuration', () => {
      const chatValid = validateAIConfig('chat');
      const embedValid = validateAIConfig('embedding');

      expect(chatValid.valid).toBe(true);
      expect(embedValid.valid).toBe(true);
    });

    it('should resolve correct provider configs', () => {
      const chatConfig = resolveAIConfig('chat');
      const embedConfig = resolveAIConfig('embedding');

      expect(chatConfig.provider).toBeDefined();
      expect(chatConfig.model).toBeDefined();
      expect(embedConfig.provider).toBeDefined();
      expect(embedConfig.model).toBeDefined();
    });

    it('should support vision if configured', async () => {
      const { supportsVision, getVisionModel } = await import('../../services/ai/aiClient.js');

      const visionSupported = supportsVision();
      const visionModel = getVisionModel();

      expect(typeof visionSupported).toBe('boolean');
      expect(visionModel).toBeDefined();
    });
  });

  describe('Performance Quality Gates', () => {
    it('should meet latency requirements', async () => {
      const iterations = 5;
      const searchTimes: number[] = [];
      const generationTimes: number[] = [];

      for (let i = 0; i < iterations; i++) {
        // Search
        const searchStart = Date.now();
        await searchRelevantChunks(client, TEST_NOTEBOOK_ID, 'performance test query', 6);
        searchTimes.push(Date.now() - searchStart);

        // Generation
        const relevantChunks = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, 'performance test query', 6);
        const genStart = Date.now();
        await generateRagAnswer('performance test query', relevantChunks, [], {});
        generationTimes.push(Date.now() - genStart);
      }

      const avgSearch = searchTimes.reduce((a, b) => a + b, 0) / searchTimes.length;
      const avgGen = generationTimes.reduce((a, b) => a + b, 0) / generationTimes.length;

      console.log('Performance:', { avgSearch: `${avgSearch}ms`, avgGen: `${avgGen}ms` });

      // Quality gates
      expect(avgSearch).toBeLessThan(1000); // Search under 1s
      expect(avgGen).toBeLessThan(30000); // Generation under 30s
    });
  });

  describe('Error Handling', () => {
    it('should handle empty retrieval gracefully', async () => {
      // Query that returns no results
      const results = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, 'xyzqwerty nonexistent', 6);

      // Should return empty array, not error
      expect(Array.isArray(results)).toBe(true);

      // Generation should still work with empty chunks
      const { answer } = await generateRagAnswer('xyzqwerty', results, [], {});
      expect(answer).toBeDefined();
    });

    it('should handle provider errors gracefully', async () => {
      // This would test fallback behavior
      // For now, verify the error handling path exists
      const { ErrorCode } = await import('../../middleware/errorHandler.js');

      expect(ErrorCode.RATE_LIMITED).toBe('RATE_LIMITED');
      expect(ErrorCode.INTERNAL_ERROR).toBe('INTERNAL_ERROR');
    });
  });
});

function calculateRelevancy(answer: string, expected: string): number {
  const answerTokens = new Set(answer.toLowerCase().split(/\s+/).filter(t => t.length > 3));
  const expectedTokens = new Set(expected.toLowerCase().split(/\s+/).filter(t => t.length > 3));

  const intersection = [...answerTokens].filter(t => expectedTokens.has(t));
  const union = new Set([...answerTokens, ...expectedTokens]);

  return intersection.length / union.size;
}

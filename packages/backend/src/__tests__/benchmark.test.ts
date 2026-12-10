/**
 * Performance Benchmark Tests
 * Tests for latency (p50/p95/p99), throughput, memory usage, token consumption
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { getPool } from '../db/init.js';
import { searchRelevantChunks, generateRagAnswer, generateRagAnswerStream } from '../services/rag.js';
import { callChatCompletion, generateEmbedding } from '../services/ai/aiClient.js';
import { v4 as uuidv4 } from 'uuid';
import { seedRagTestNotebook } from './fixtures/ragTestNotebook.js';
import type { PoolClient } from 'pg';
import fs from 'fs';
import path from 'path';

const logger = createLogger('benchmark-test');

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
  const docContent = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-technical-doc.md'), 'utf-8');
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

function percentile(arr: number[], p: number): number {
  const sorted = [...arr].sort((a, b) => a - b);
  const index = Math.ceil(p / 100 * sorted.length) - 1;
  return sorted[Math.max(0, index)];
}

function getMemoryUsage(): number {
  return process.memoryUsage().heapUsed / 1024 / 1024; // MB
}

describe('Performance Benchmarks', () => {
  describe('Latency Tests', () => {
    it('should measure p50/p95/p99 for vector search', async () => {
      const iterations = 30;
      const times: number[] = [];

      for (let i = 0; i < iterations; i++) {
        const start = Date.now();
        await searchRelevantChunks(client, TEST_NOTEBOOK_ID, 'test query for benchmark', 10);
        times.push(Date.now() - start);
      }

      const p50 = percentile(times, 50);
      const p95 = percentile(times, 95);
      const p99 = percentile(times, 99);

      console.log(`Vector Search Latency: p50=${p50}ms, p95=${p95}ms, p99=${p99}ms`);

      expect(p50).toBeLessThan(200);
      expect(p95).toBeLessThan(500);
      expect(p99).toBeLessThan(1000);
    });

    it('should measure p50/p95/p99 for RAG answer generation', async () => {
      const iterations = 10;
      const times: number[] = [];

      for (let i = 0; i < iterations; i++) {
        const relevantChunks = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, 'benchmark query', 6);
        const start = Date.now();
        await generateRagAnswer('benchmark query', relevantChunks, [], {});
        times.push(Date.now() - start);
      }

      const p50 = percentile(times, 50);
      const p95 = percentile(times, 95);
      const p99 = percentile(times, 99);

      console.log(`RAG Generation Latency: p50=${p50}ms, p95=${p95}ms, p99=${p99}ms`);

      expect(p50).toBeLessThan(5000);
      expect(p95).toBeLessThan(15000);
      expect(p99).toBeLessThan(30000);
    });

    it('should measure p50/p95/p99 for embedding generation', async () => {
      const iterations = 20;
      const times: number[] = [];

      for (let i = 0; i < iterations; i++) {
        const start = Date.now();
        await generateEmbedding('Test text for embedding benchmark');
        times.push(Date.now() - start);
      }

      const p50 = percentile(times, 50);
      const p95 = percentile(times, 95);
      const p99 = percentile(times, 99);

      console.log(`Embedding Latency: p50=${p50}ms, p95=${p95}ms, p99=${p99}ms`);

      expect(p50).toBeLessThan(1000);
      expect(p95).toBeLessThan(3000);
      expect(p99).toBeLessThan(5000);
    });
  });

  describe('Throughput Tests', () => {
    it('should handle sequential requests efficiently', async () => {
      const requestCount = 20;
      const start = Date.now();

      for (let i = 0; i < requestCount; i++) {
        const relevantChunks = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, `query ${i}`, 6);
        await generateRagAnswer(`query ${i}`, relevantChunks, [], {});
      }

      const totalTime = Date.now() - start;
      const throughput = requestCount / (totalTime / 1000); // req/sec

      console.log(`Sequential Throughput: ${throughput.toFixed(2)} req/sec`);
      expect(throughput).toBeGreaterThan(0.5);
    });

    it('should handle concurrent requests', async () => {
      const concurrentCount = 5;
      const requestsPerClient = 3;

      const runConcurrent = async () => {
        for (let i = 0; i < requestsPerClient; i++) {
          const relevantChunks = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, `concurrent query ${i}`, 6);
          await generateRagAnswer(`concurrent query ${i}`, relevantChunks, [], {});
        }
      };

      const start = Date.now();
      await Promise.all(Array(concurrentCount).fill(null).map(() => runConcurrent()));
      const totalTime = Date.now() - start;

      const totalRequests = concurrentCount * requestsPerClient;
      const throughput = totalRequests / (totalTime / 1000);

      console.log(`Concurrent Throughput (${concurrentCount} clients): ${throughput.toFixed(2)} req/sec`);
      expect(throughput).toBeGreaterThan(1.0);
    });
  });

  describe('Memory Usage', () => {
    it('should track memory during sustained load', async () => {
      const initialMemory = getMemoryUsage();
      const samples: number[] = [];

      for (let i = 0; i < 50; i++) {
        const relevantChunks = await searchRelevantChunks(client, TEST_NOTEBOOK_ID, `memory test ${i}`, 10);
        await generateRagAnswer(`memory test ${i}`, relevantChunks, [], {});

        if (i % 5 === 0) {
          samples.push(getMemoryUsage());
        }
      }

      const finalMemory = getMemoryUsage();
      const maxMemory = Math.max(...samples, finalMemory);
      const memoryGrowth = maxMemory - initialMemory;

      console.log(`Memory: initial=${initialMemory.toFixed(2)}MB, max=${maxMemory.toFixed(2)}MB, growth=${memoryGrowth.toFixed(2)}MB`);

      // Memory growth should be reasonable (no major leaks)
      expect(memoryGrowth).toBeLessThan(100); // Less than 100MB growth
    });
  });

  describe('Token Consumption', () => {
    it('should track token usage for chat completions', async () => {
      const { callChatCompletion } = await import('../services/ai/aiClient.js');

      const messages = [
        { role: 'system' as const, content: 'You are a helpful assistant.' },
        { role: 'user' as const, content: 'Explain SourcePilot architecture in detail.' }
      ];

      const start = Date.now();
      const response = await callChatCompletion(messages, { maxTokens: 1000 });
      const duration = Date.now() - start;

      // Estimate tokens
      const promptTokens = estimateTokens(messages.map(m => m.content).join(' '));
      const responseTokens = estimateTokens(response);
      const totalTokens = promptTokens + responseTokens;

      console.log(`Token Usage: prompt=${promptTokens}, response=${responseTokens}, total=${totalTokens}, duration=${duration}ms`);

      expect(response.length).toBeGreaterThan(0);
      expect(totalTokens).toBeLessThan(2000);
    });

    it('should track token usage for embeddings', async () => {
      const text = 'Test text for token counting benchmark '.repeat(50);

      const start = Date.now();
      await generateEmbedding(text);
      const duration = Date.now() - start;

      const tokens = estimateTokens(text);
      console.log(`Embedding Tokens: ${tokens}, duration=${duration}ms`);

      expect(tokens).toBeGreaterThan(0);
    });
  });

  describe('Provider Comparison', () => {
    it('should log provider config for comparison', async () => {
      const { resolveAIConfig } = await import('../services/ai/config.js');

      const chatConfig = resolveAIConfig('chat');
      const embedConfig = resolveAIConfig('embedding');

      console.log('Chat Provider:', {
        provider: chatConfig.provider,
        model: chatConfig.model,
        baseUrl: chatConfig.baseUrl
      });

      console.log('Embedding Provider:', {
        provider: embedConfig.provider,
        model: embedConfig.model,
        baseUrl: embedConfig.baseUrl
      });

      expect(chatConfig.provider).toBeDefined();
      expect(embedConfig.provider).toBeDefined();
    });
  });
});

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
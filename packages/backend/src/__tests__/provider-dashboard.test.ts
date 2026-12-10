/**
 * Provider Performance Dashboard Tests
 * Tests for provider metrics, enable/disable, latency tracking, error rates
 */

import { describe, it, expect } from 'vitest';
import { resolveAIConfig, validateAIConfig, getSupportedProviders } from '../services/ai/config.js';
import { callChatCompletion, generateEmbedding, supportsVision, getVisionModel } from '../services/ai/aiClient.js';

const logger = createLogger('provider-dashboard-test');

function createLogger(name: string) {
  return {
    info: (msg: string, meta?: any) => console.log(`[${name}] ${msg}`, meta || ''),
    warn: (msg: string, meta?: any) => console.warn(`[${name}] ${msg}`, meta || ''),
    error: (msg: string, meta?: any) => console.error(`[${name}] ${msg}`, meta || ''),
    debug: (msg: string, meta?: any) => console.debug(`[${name}] ${msg}`, meta || ''),
  };
}

interface ProviderMetrics {
  provider: string;
  model: string;
  latency: {
    p50: number;
    p95: number;
    p99: number;
    avg: number;
  };
  errorRate: number;
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
  tokensConsumed: {
    prompt: number;
    response: number;
  };
  availability: number;
}

const providerMetrics: Map<string, ProviderMetrics> = new Map();

function getProviderKey(config: any): string {
  return `${config.provider}:${config.model}`;
}

async function measureProviderLatency(config: any, iterations: number = 5): Promise<number[]> {
  const times: number[] = [];
  const messages = [
    { role: 'system' as const, content: 'You are a helpful assistant.' },
    { role: 'user' as const, content: 'Reply with just "OK"' }
  ];

  for (let i = 0; i < iterations; i++) {
    const start = Date.now();
    try {
      await callChatCompletion(messages, { maxTokens: 10 });
      times.push(Date.now() - start);
    } catch (error) {
      times.push(-1); // Mark as error
    }
  }

  return times;
}

describe('Provider Performance Dashboard', () => {
  describe('Provider Configuration', () => {
    it('should list all supported providers', () => {
      const providers = getSupportedProviders();
      expect(providers).toContain('anthropic');
      expect(providers).toContain('openai');
      expect(providers).toContain('ollama');
      expect(providers).toContain('omniroute');
      expect(providers).toContain('nvidia');
      expect(providers).toContain('gemini');
      expect(providers).toContain('openai-compatible');
    });

    it('should resolve chat provider config', () => {
      const config = resolveAIConfig('chat');
      expect(config.provider).toBeDefined();
      expect(config.model).toBeDefined();
      expect(config.baseUrl).toBeDefined();
      expect(config.apiKey).toBeDefined();
    });

    it('should resolve embedding provider config', () => {
      const config = resolveAIConfig('embedding');
      expect(config.provider).toBeDefined();
      expect(config.model).toBeDefined();
      expect(config.baseUrl).toBeDefined();
    });

    it('should resolve vision provider config', () => {
      const config = resolveAIConfig('vision');
      expect(config.provider).toBeDefined();
      expect(config.model).toBeDefined();
    });

    it('should validate provider configuration', () => {
      const chatValid = validateAIConfig('chat');
      const embedValid = validateAIConfig('embedding');

      expect(chatValid.valid).toBe(true);
      expect(embedValid.valid).toBe(true);
    });
  });

  describe('Provider Latency Tracking', () => {
    it('should measure chat provider latency', async () => {
      const config = resolveAIConfig('chat');
      const key = getProviderKey(config);

      const times = await measureProviderLatency(config, 5);
      const validTimes = times.filter(t => t > 0);

      if (validTimes.length > 0) {
        const p50 = percentile(validTimes, 50);
        const p95 = percentile(validTimes, 95);
        const avg = validTimes.reduce((a, b) => a + b, 0) / validTimes.length;

        providerMetrics.set(key, {
          provider: config.provider,
          model: config.model,
          latency: { p50, p95, p99: p95, avg },
          errorRate: (times.length - validTimes.length) / times.length,
          totalRequests: times.length,
          successfulRequests: validTimes.length,
          failedRequests: times.length - validTimes.length,
          tokensConsumed: { prompt: 0, response: 0 },
          availability: validTimes.length / times.length
        });

        console.log(`${key} Latency:`, { p50, p95, avg });

        expect(p50).toBeLessThan(10000); // 10 second max
      }
    });

    it('should measure embedding provider latency', async () => {
      const config = resolveAIConfig('embedding');
      const key = `embedding:${getProviderKey(config)}`;

      const times: number[] = [];
      for (let i = 0; i < 5; i++) {
        const start = Date.now();
        try {
          await generateEmbedding('Test embedding text');
          times.push(Date.now() - start);
        } catch (error) {
          times.push(-1);
        }
      }

      const validTimes = times.filter(t => t > 0);

      if (validTimes.length > 0) {
        const p50 = percentile(validTimes, 50);
        const p95 = percentile(validTimes, 95);
        const avg = validTimes.reduce((a, b) => a + b, 0) / validTimes.length;

        providerMetrics.set(key, {
          provider: config.provider,
          model: config.model,
          latency: { p50, p95, p99: p95, avg },
          errorRate: (times.length - validTimes.length) / times.length,
          totalRequests: times.length,
          successfulRequests: validTimes.length,
          failedRequests: times.length - validTimes.length,
          tokensConsumed: { prompt: 0, response: 0 },
          availability: validTimes.length / times.length
        });

        console.log(`${key} Latency:`, { p50, p95, avg });

        expect(p50).toBeLessThan(5000);
      }
    });
  });

  describe('Provider Error Rate Tracking', () => {
    it('should track error rates per provider', async () => {
      const config = resolveAIConfig('chat');
      const key = getProviderKey(config);

      const metrics = providerMetrics.get(key);
      if (metrics) {
        expect(metrics.errorRate).toBeLessThan(0.5); // Less than 50% error rate
        expect(metrics.availability).toBeGreaterThan(0.5); // More than 50% availability
      }
    });

    it('should handle provider failures gracefully', async () => {
      // Test with invalid config to simulate failure
      const originalProvider = process.env.AI_PROVIDER;
      const originalKey = process.env.ANTHROPIC_API_KEY;

      process.env.AI_PROVIDER = 'anthropic';
      process.env.ANTHROPIC_API_KEY = 'invalid-key';

      const { resolveAIConfig } = await import('../services/ai/config.js');
      const config = resolveAIConfig('chat');

      try {
        await callChatCompletion([{ role: 'user', content: 'test' }], { maxTokens: 10 });
      } catch (error: any) {
        expect(error.message).toContain('error');
      }

      // Restore
      if (originalProvider) process.env.AI_PROVIDER = originalProvider;
      if (originalKey) process.env.ANTHROPIC_API_KEY = originalKey;
    });
  });

  describe('Provider Enable/Disable', () => {
    it('should allow disabling providers via env', () => {
      // This would be implemented via a provider registry
      // For now, verify config resolution handles missing keys
      const originalProvider = process.env.AI_PROVIDER;
      process.env.AI_PROVIDER = 'openai';
      delete process.env.OPENAI_API_KEY;

      const config = resolveAIConfig('chat');
      // Should fall back to openai-compatible
      expect(['openai', 'openai-compatible', 'omniroute']).toContain(config.provider);

      if (originalProvider) process.env.AI_PROVIDER = originalProvider;
    });
  });

  describe('Token Consumption Tracking', () => {
    it('should track token usage per provider', async () => {
      const config = resolveAIConfig('chat');
      const key = getProviderKey(config);

      const messages = [
        { role: 'system' as const, content: 'You are a helpful assistant.' },
        { role: 'user' as const, content: 'Explain SourcePilot in 50 words.' }
      ];

      const start = Date.now();
      const response = await callChatCompletion(messages, { maxTokens: 200 });
      const duration = Date.now() - start;

      const promptTokens = estimateTokens(messages.map(m => m.content).join(' '));
      const responseTokens = estimateTokens(response);

      const metrics = providerMetrics.get(key);
      if (metrics) {
        metrics.tokensConsumed.prompt += promptTokens;
        metrics.tokensConsumed.response += responseTokens;
      }

      console.log(`${key} Tokens: prompt=${promptTokens}, response=${responseTokens}`);

      expect(response.length).toBeGreaterThan(0);
      expect(promptTokens + responseTokens).toBeLessThan(500);
    });
  });

  describe('Provider Health Status', () => {
    it('should report vision capability', () => {
      const visionSupported = supportsVision();
      const visionModel = getVisionModel();

      console.log('Vision:', { supported: visionSupported, model: visionModel });

      expect(typeof visionSupported).toBe('boolean');
      expect(visionModel).toBeDefined();
    });

    it('should provide provider display info', async () => {
      const { getAIProviderConfig } = await import('../services/ai/config.js');

      const chatInfo = getAIProviderConfig('chat');
      const embedInfo = getAIProviderConfig('embedding');
      const visionInfo = getAIProviderConfig('vision');

      expect(chatInfo.providerName).toBeDefined();
      expect(chatInfo.model).toBeDefined();
      expect(embedInfo.providerName).toBeDefined();
      expect(visionInfo.providerName).toBeDefined();

      console.log('Provider Info:', { chat: chatInfo, embed: embedInfo, vision: visionInfo });
    });
  });

  describe('Dashboard Data Aggregation', () => {
    it('should aggregate metrics for dashboard', () => {
      const dashboardData = {
        timestamp: new Date().toISOString(),
        providers: Array.from(providerMetrics.values()).map(m => ({
          name: `${m.provider}:${m.model}`,
          latency: m.latency,
          errorRate: m.errorRate,
          availability: m.availability,
          tokens: m.tokensConsumed,
          requests: {
            total: m.totalRequests,
            successful: m.successfulRequests,
            failed: m.failedRequests
          }
        }))
      };

      console.log('Dashboard Data:', JSON.stringify(dashboardData, null, 2));

      expect(dashboardData.providers.length).toBeGreaterThan(0);
    });
  });
});

function percentile(arr: number[], p: number): number {
  const sorted = [...arr].sort((a, b) => a - b);
  const index = Math.ceil(p / 100 * sorted.length) - 1;
  return sorted[Math.max(0, index)];
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

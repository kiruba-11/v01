import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { resolveAIConfig } from '../config.js';

describe('AI Config Resolution', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    // Clear all relevant env vars
    delete process.env.AI_PROVIDER;
    delete process.env.AI_MODEL;
    delete process.env.AI_EMBEDDING_MODEL;
    delete process.env.EMBEDDING_MODEL;
    delete process.env.MODEL;
    delete process.env.AI_API_KEY;
    delete process.env.API_KEY;
    delete process.env.AI_BASE_URL;
    delete process.env.BASE_URL;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_BASE_URL;
    delete process.env.ANTHROPIC_MODEL;
    delete process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_BASE_URL;
    delete process.env.OPENAI_MODEL;
    delete process.env.OPENAI_EMBEDDING_MODEL;
    delete process.env.NVIDIA_API_KEY;
    delete process.env.NVIDIA_BASE_URL;
    delete process.env.NVIDIA_MODEL;
    delete process.env.NVIDIA_EMBEDDING_MODEL;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_BASE_URL;
    delete process.env.GEMINI_MODEL;
    delete process.env.GEMINI_EMBEDDING_MODEL;
    delete process.env.OLLAMA_API_KEY;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.OLLAMA_MODEL;
    delete process.env.OLLAMA_EMBEDDING_MODEL;
    delete process.env.CUSTOM_AI_API_KEY;
    delete process.env.CUSTOM_AI_BASE_URL;
    delete process.env.CUSTOM_AI_MODEL;
    delete process.env.FREELLM_API_KEY;
    delete process.env.FREELLM_BASE_URL;
    delete process.env.FREELLM_MODEL;
    delete process.env.OMNIROUTE_API_KEY;
    delete process.env.OMNI_API_KEY;
    delete process.env.OMNIROUTE_BASE_URL;
    delete process.env.OMNIROUTE_MODEL;
  });

  afterEach(() => {
    // Restore original env
    process.env = { ...originalEnv };
  });

  it('uses only absolute HTTP URLs from the legacy BASE_URL setting', () => {
    process.env.AI_PROVIDER = 'ollama';
    process.env.BASE_URL = '/';
    expect(resolveAIConfig().baseUrl).toBe('http://localhost:11434/v1');

    process.env.BASE_URL = 'http://localhost:11435/v1';
    expect(resolveAIConfig().baseUrl).toBe('http://localhost:11435/v1');
  });

  it('resolves Ollama provider from OLLAMA_BASE_URL or model', () => {
    process.env.AI_PROVIDER = 'ollama';
    process.env.AI_MODEL = 'qwen2.5-coder:7b';
    process.env.OLLAMA_BASE_URL = 'http://localhost:11434';

    const config = resolveAIConfig('chat');
    expect(config.provider).toBe('ollama');
    expect(config.model).toBe('qwen2.5-coder:7b');
    // The baseUrl may or may not have /v1 depending on config
    expect(config.baseUrl).toBe('http://localhost:11434/v1');
    expect(config.apiKey).toBe('ollama');
  });

  it('resolves Anthropic Claude from ANTHROPIC_API_KEY', () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-key';

    const config = resolveAIConfig('chat');
    expect(config.provider).toBe('anthropic');
    expect(config.apiKey).toBe('sk-ant-test-key');
    expect(config.baseUrl).toContain('anthropic.com');
  });

  it('resolves OpenAI from OPENAI_API_KEY', () => {
    process.env.OPENAI_API_KEY = 'sk-proj-test';

    const config = resolveAIConfig('chat');
    expect(config.provider).toBe('openai');
    expect(config.apiKey).toBe('sk-proj-test');
    expect(config.model).toBe('gpt-4o');
  });

  it('resolves NVIDIA NIM from NVIDIA_API_KEY', () => {
    process.env.NVIDIA_API_KEY = 'nvapi-test';

    const config = resolveAIConfig('chat');
    expect(config.provider).toBe('nvidia');
    expect(config.apiKey).toBe('nvapi-test');
    expect(config.baseUrl).toContain('nvidia.com');
  });
});

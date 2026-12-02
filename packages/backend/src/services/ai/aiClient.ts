import { ChatMessage, ChatOptions, ChatImage } from './types.js';
import { resolveAIConfig } from './config.js';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger('ai-client');

// Structured AI request logging interface
interface AIRequestLog {
  requestId?: string;
  provider: string;
  model: string;
  baseUrl: string;
  promptTokens?: number;
  responseTokens?: number;
  durationMs?: number;
  status: 'success' | 'error';
  error?: string;
  timestamp?: string;
}

function logAIRequest(log: AIRequestLog): void {
  logger.info('AI Request/Response', {
    ...log,
    timestamp: log.timestamp || new Date().toISOString(),
  });
}

// Simple token estimation (actual tokens require tiktoken)
function estimateTokens(text: string): number {
  // Rough approximation: 1 token ≈ 4 characters in English
  return Math.ceil(text.length / 4);
}

/**
 * Convert messages to Anthropic format with image support
 */
function formatMessagesForAnthropic(messages: ChatMessage[]): any[] {
  return messages
    .filter(m => m.role !== 'system')
    .map(m => {
      if (m.images && m.images.length > 0) {
        // Anthropic format for images
        const content: any[] = [
          { type: 'text', text: m.content || '' },
          ...m.images.map(img => ({
            type: 'image' as const,
            source: {
              type: 'base64' as const,
              media_type: img.mimeType || 'image/jpeg',
              data: img.data,
            },
          })),
        ];
        return { role: m.role, content };
      }
      return { role: m.role, content: m.content };
    });
}

/**
 * Convert messages to OpenAI format with image support
 */
function formatMessagesForOpenAI(messages: ChatMessage[]): any[] {
  return messages.map(m => {
    if (m.images && m.images.length > 0) {
      // OpenAI format for images
      const content: any[] = [
        { type: 'text', text: m.content || '' },
        ...m.images.map(img => ({
          type: 'image_url' as const,
          image_url: {
            url: img.type === 'url' ? img.data : `data:${img.mimeType || 'image/jpeg'};base64,${img.data}`,
          },
        })),
      ];
      return { role: m.role, content };
    }
    return { role: m.role, content: m.content };
  });
}

export async function callChatCompletion(messages: ChatMessage[], options: ChatOptions = {}, requestId?: string): Promise<string> {
  const config = resolveAIConfig('chat');
  const activeModel = options.model || config.model;
  const reqId = requestId || (globalThis as any).currentRequestId || 'unknown';

  const startTime = Date.now();
  const promptTokens = messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);

  logAIRequest({
    requestId: reqId,
    provider: config.provider,
    model: activeModel,
    baseUrl: config.baseUrl,
    status: 'success',
    promptTokens,
  });

  try {
    // 1. Anthropic Native Messages API
    if (config.provider === 'anthropic' || (config.baseUrl.includes('anthropic.com'))) {
      const apiKey = config.apiKey || process.env.ANTHROPIC_API_KEY;
      if (!apiKey) {
        throw new Error('Anthropic API key is required (set ANTHROPIC_API_KEY)');
      }

      const systemMsg = messages.find(m => m.role === 'system')?.content;
      const chatMsgs = formatMessagesForAnthropic(messages);

      const res = await fetch(`${config.baseUrl}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: activeModel,
          max_tokens: options.maxTokens || 4000,
          system: systemMsg,
          messages: chatMsgs,
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Anthropic API error (${res.status}): ${errText}`);
      }

      const data: any = await res.json();
      const responseText = data.content && data.content[0] ? data.content[0].text : '';
      const durationMs = Date.now() - startTime;
      const responseTokens = estimateTokens(responseText);

      logAIRequest({
        requestId,
        provider: config.provider,
        model: activeModel,
        baseUrl: config.baseUrl,
        promptTokens,
        responseTokens,
        durationMs,
        status: 'success',
      });

      return responseText;
    }

    // 2. OpenAI-Compatible API (OmniRoute, Ollama, OpenAI, NVIDIA, Gemini OpenAI compatibility layer, Groq, DeepSeek, Custom)
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    if (config.apiKey && config.apiKey !== 'ollama' && config.apiKey !== 'ollama-local') {
      headers['Authorization'] = `Bearer ${config.apiKey}`;
    }

    const openAIMessages = formatMessagesForOpenAI(messages);

    const body: any = {
      model: activeModel,
      messages: openAIMessages,
      temperature: options.temperature ?? 0.3,
      max_tokens: options.maxTokens || 4000,
    };

    if (options.responseFormat === 'json_object') {
      body.response_format = { type: 'json_object' };
    }

    const res = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errText = await res.text();
      logAIRequest({
        requestId,
        provider: config.provider,
        model: activeModel,
        baseUrl: config.baseUrl,
        promptTokens,
        durationMs: Date.now() - startTime,
        status: 'error',
        error: `AI Provider (${config.provider}) error (${res.status}): ${errText}`,
      });
      throw new Error(`AI Provider (${config.provider}) error (${res.status}): ${errText}`);
    }

    const data: any = await res.json();
    const responseText = data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content
      : '';
    const durationMs = Date.now() - startTime;
    const responseTokens = estimateTokens(responseText);

    logAIRequest({
      requestId,
      provider: config.provider,
      model: activeModel,
      baseUrl: config.baseUrl,
      promptTokens,
      responseTokens,
      durationMs,
      status: 'success',
    });

    return responseText;
  } catch (error: any) {
    logAIRequest({
      requestId,
      provider: config.provider,
      model: activeModel,
      baseUrl: config.baseUrl,
      promptTokens,
      durationMs: Date.now() - startTime,
      status: 'error',
      error: error.message,
    });
    throw error;
  }
}

export async function* callChatCompletionStream(messages: ChatMessage[], options: ChatOptions = {}, requestId?: string, signal?: AbortSignal): AsyncGenerator<string, void, unknown> {
  const config = resolveAIConfig('chat');
  const activeModel = options.model || config.model;
  const reqId = requestId || (globalThis as any).currentRequestId || 'unknown';

  const startTime = Date.now();
  const promptTokens = messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);

  logAIRequest({
    requestId: reqId,
    provider: config.provider,
    model: activeModel,
    baseUrl: config.baseUrl,
    status: 'success',
    promptTokens,
  });

  try {
    // 1. Anthropic Native Messages API - Streaming
    if (config.provider === 'anthropic' || (config.baseUrl.includes('anthropic.com'))) {
      const apiKey = config.apiKey || process.env.ANTHROPIC_API_KEY;
      if (!apiKey) {
        throw new Error('Anthropic API key is required (set ANTHROPIC_API_KEY)');
      }

      const systemMsg = messages.find(m => m.role === 'system')?.content;
      const chatMsgs = formatMessagesForAnthropic(messages);

      const res = await fetch(`${config.baseUrl}/messages`, {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: activeModel,
          max_tokens: options.maxTokens || 4000,
          system: systemMsg,
          messages: chatMsgs,
          stream: true,
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Anthropic API error (${res.status}): ${errText}`);
      }

      const reader = res.body?.getReader();
      if (!reader) {
        throw new Error('No response body reader available');
      }

      const decoder = new TextDecoder();
      let buffer = '';
      let responseText = '';

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          for (const line of lines) {
            if (line.startsWith('data: ')) {
              const data = line.slice(6);
              if (data === '[DONE]' || JSON.parse(data).type === 'message_stop') {
                const durationMs = Date.now() - startTime;
                const responseTokens = estimateTokens(responseText);
                logAIRequest({
                  requestId,
                  provider: config.provider,
                  model: activeModel,
                  baseUrl: config.baseUrl,
                  promptTokens,
                  responseTokens,
                  durationMs,
                  status: 'success',
                });
                return;
              }
              const parsed = JSON.parse(data);
              if (parsed.type === 'error') throw new Error('The AI provider returned a stream error');
              if (parsed.type === 'content_block_delta' && typeof parsed.delta?.text === 'string') {
                responseText += parsed.delta.text;
                yield parsed.delta.text;
              }
            }
          }
        }
        throw new Error('The AI provider closed the stream before completion');
      } finally {
        try { await reader.cancel(); } finally { reader.releaseLock(); }
      }
    }

    // 2. OpenAI-Compatible API Streaming
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    if (config.apiKey && config.apiKey !== 'ollama' && config.apiKey !== 'ollama-local') {
      headers['Authorization'] = `Bearer ${config.apiKey}`;
    }

    const openAIMessages = formatMessagesForOpenAI(messages);

    const body: any = {
      model: activeModel,
      messages: openAIMessages,
      temperature: options.temperature ?? 0.3,
      max_tokens: options.maxTokens || 4000,
      stream: true,
    };

    if (options.responseFormat === 'json_object') {
      body.response_format = { type: 'json_object' };
    }

    const res = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      signal,
      headers,
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errText = await res.text();
      logAIRequest({
        requestId,
        provider: config.provider,
        model: activeModel,
        baseUrl: config.baseUrl,
        promptTokens,
        durationMs: Date.now() - startTime,
        status: 'error',
        error: `AI Provider (${config.provider}) error (${res.status}): ${errText}`,
      });
      throw new Error(`AI Provider (${config.provider}) error (${res.status}): ${errText}`);
    }

    const reader = res.body?.getReader();
    if (!reader) {
      throw new Error('No response body reader available');
    }

    const decoder = new TextDecoder();
    let buffer = '';
    let responseText = '';
    let finished = false;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const data = line.slice(6);
            if (data === '[DONE]') {
              const durationMs = Date.now() - startTime;
              const responseTokens = estimateTokens(responseText);
              logAIRequest({
                requestId,
                provider: config.provider,
                model: activeModel,
                baseUrl: config.baseUrl,
                promptTokens,
                responseTokens,
                durationMs,
                status: 'success',
              });
              return;
            }
            const parsed = JSON.parse(data);
            if (parsed.error) throw new Error('The AI provider returned a stream error');
            const choice = parsed.choices?.[0];
            if (choice?.finish_reason) finished = true;
            const content = choice?.delta?.content;
            if (typeof content === 'string' && content) {
              responseText += content;
              yield content;
            }
          }
        }
      }
      if (!finished) throw new Error('The AI provider closed the stream before completion');
    } finally {
      try { await reader.cancel(); } finally { reader.releaseLock(); }
    }
  } catch (error: any) {
    logAIRequest({
      requestId,
      provider: config.provider,
      model: activeModel,
      baseUrl: config.baseUrl,
      promptTokens,
      durationMs: Date.now() - startTime,
      status: 'error',
      error: error.message,
    });
    throw error;
  }
}

/**
 * Check if the provider supports real embeddings
 */
function providerSupportsEmbeddings(config: any): boolean {
  const embeddingProviders = ['openai', 'nvidia', 'gemini', 'anthropic'];
  // OpenAI-compatible may or may not support embeddings - check base URL
  if (config.provider === 'openai-compatible' || config.provider === 'omniroute') {
    // Allow explicit override via env var
    return process.env.ENABLE_PSEUDO_EMBEDDINGS !== 'true';
  }
  return embeddingProviders.includes(config.provider);
}

export async function generateEmbedding(text: string, requestId?: string): Promise<number[]> {
  const config = resolveAIConfig('embedding');
  const allowPseudoEmbeddings = process.env.ENABLE_PSEUDO_EMBEDDINGS === 'true';
  const supportsEmbeddings = providerSupportsEmbeddings(config);
  const reqId = requestId || (globalThis as any).currentRequestId || 'unknown';

  const startTime = Date.now();
  const promptTokens = estimateTokens(text);

  logAIRequest({
    requestId: reqId,
    provider: config.provider,
    model: config.model,
    baseUrl: config.baseUrl,
    status: 'success',
    promptTokens,
  });

  // If provider doesn't support embeddings and pseudo-embeddings not explicitly enabled, throw error
  if (!supportsEmbeddings && !allowPseudoEmbeddings) {
    const errorMsg = `Embedding provider "${config.provider}" does not support real embeddings. ` +
      `Set ENABLE_PSEUDO_EMBEDDINGS=true to allow pseudo-embeddings (not recommended for production), ` +
      `or configure a provider that supports embeddings (openai, nvidia, gemini).`;
    logger.error('Embedding generation failed', {
      provider: config.provider,
      model: config.model,
      error: errorMsg
    });
    logAIRequest({
      requestId,
      provider: config.provider,
      model: config.model,
      baseUrl: config.baseUrl,
      promptTokens,
      durationMs: Date.now() - startTime,
      status: 'error',
      error: errorMsg,
    });
    throw new Error(errorMsg);
  }

  // If pseudo-embeddings explicitly allowed or provider doesn't support real embeddings
  if (!supportsEmbeddings || allowPseudoEmbeddings) {
    if (allowPseudoEmbeddings) {
      logger.warn('Using pseudo-embeddings because ENABLE_PSEUDO_EMBEDDINGS=true is set. This is not recommended for production use.');
    } else {
      logger.warn(`Provider "${config.provider}" doesn't support real embeddings, using pseudo-embeddings. Set ENABLE_PSEUDO_EMBEDDINGS=true to suppress this warning.`);
    }
    logAIRequest({
      requestId,
      provider: config.provider,
      model: config.model,
      baseUrl: config.baseUrl,
      promptTokens,
      durationMs: Date.now() - startTime,
      responseTokens: 1536,
      status: 'success',
    });
    return generatePseudoEmbedding(text, 1536);
  }

  try {
    const [vector] = await embedSourceBatch([text]);
    logAIRequest({
      requestId,
      provider: config.provider,
      model: config.model,
      baseUrl: config.baseUrl,
      promptTokens,
      responseTokens: vector.length,
      durationMs: Date.now() - startTime,
      status: 'success',
    });
    return vector;
  } catch (error) {
    logAIRequest({
      requestId,
      provider: config.provider,
      model: config.model,
      baseUrl: config.baseUrl,
      promptTokens,
      durationMs: Date.now() - startTime,
      status: 'error',
      error: error instanceof Error ? error.message : 'Embedding provider failed',
    });
    return generatePseudoEmbedding(text, 1536);
  }
}

/**
 * Embeddings for source indexing. Provider failures must reach the worker so it
 * can retry instead of mixing synthetic and real vectors in the same index.
 */
export async function embedSourceBatch(texts: string[]): Promise<number[][]> {
  const config = resolveAIConfig('embedding');
  if (process.env.ENABLE_PSEUDO_EMBEDDINGS === 'true') {
    return texts.map(text => generatePseudoEmbedding(text, 1536));
  }
  if (!providerSupportsEmbeddings(config)) {
    throw new Error('The configured provider does not support embeddings.');
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.apiKey && config.apiKey !== 'ollama' && config.apiKey !== 'ollama-local') {
    headers.Authorization = `Bearer ${config.apiKey}`;
  }

  async function request(input: string | string[], dimensions?: number): Promise<number[][] | null> {
    let response: Response;
    try {
      response = await fetch(`${config.baseUrl}/embeddings`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ input, model: config.model, encoding_format: 'float', dimensions }),
        signal: AbortSignal.timeout(30000),
      });
    } catch {
      throw new Error('Could not connect to the embedding provider.');
    }
    if (!response.ok) {
      await response.body?.cancel();
      if ((dimensions || Array.isArray(input)) && [400, 413, 422].includes(response.status)) return null;
      throw new Error(`Embedding provider returned HTTP ${response.status}.`);
    }
    const result = await response.json().catch(() => {
      throw new Error('Embedding provider returned an unreadable response.');
    });
    const count = Array.isArray(input) ? input.length : 1;
    if (!Array.isArray(result?.data) || result.data.length !== count) return null;
    const vectors = new Array<number[]>(count);
    for (const [position, entry] of result.data.entries()) {
      const index = entry?.index ?? position;
      const vector = entry?.embedding;
      if (!Number.isInteger(index) || index < 0 || index >= count || vectors[index] ||
          !Array.isArray(vector) || vector.length !== 1536 ||
          !vector.every(value => typeof value === 'number' && Number.isFinite(value))) {
        throw new Error('Embedding provider returned an invalid vector. SourcePilot requires 1536 dimensions.');
      }
      vectors[index] = vector;
    }
    return vectors;
  }

  async function compatibleRequest(input: string | string[]) {
    return (await request(input, 1536)) ?? request(input);
  }
  const input = texts.map(text => text.slice(0, 8000));
  const batch = await compatibleRequest(input.length === 1 ? input[0] : input);
  if (batch) return batch;

  // Some compatible endpoints only implement single-input requests.
  const vectors: number[][] = [];
  for (let offset = 0; offset < input.length; offset += 2) {
    const group = await Promise.allSettled(input.slice(offset, offset + 2).map(value => compatibleRequest(value)));
    for (const result of group) {
      if (result.status === 'rejected') throw result.reason;
      if (!result.value) throw new Error('Embedding provider returned no vectors.');
      vectors.push(result.value[0]);
    }
  }
  return vectors;
}

function generatePseudoEmbedding(text: string, dimensions: number): number[] {
  const vector = new Array(dimensions).fill(0);
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash << 5) - hash + text.charCodeAt(i);
    hash |= 0;
  }

  for (let i = 0; i < dimensions; i++) {
    const seed = Math.sin(hash + i) * 10000;
    vector[i] = seed - Math.floor(seed);
  }

  const magnitude = Math.sqrt(vector.reduce((sum, val) => sum + val * val, 0));
  return magnitude === 0 ? vector : vector.map(val => val / magnitude);
}

/**
 * Check if the current provider configuration supports vision
 */
export function supportsVision(): boolean {
  const config = resolveAIConfig('vision');
  // FreeLLMAPI (openai-compatible) and OmniRoute can route to vision-capable models
  // Check if the configured model or provider supports vision
  const visionProviders = ['anthropic', 'openai', 'gemini', 'openai-compatible', 'freellmapi', 'omniroute'];
  return visionProviders.includes(config.provider);
}

/**
 * Get the vision model name for the current configuration
 */
export function getVisionModel(): string {
  const config = resolveAIConfig('vision');
  return config.model;
}
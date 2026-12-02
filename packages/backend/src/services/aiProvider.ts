/**
 * AI Provider configuration module.
 *
 * This module is deprecated. Please use the new unified configuration from
 * './ai/config.js' which provides the same functionality.
 *
 * This file exists for backward compatibility and re-exports from the new location.
 */

import { AIProviderConfig } from '../services/ai/types.js';

// Re-export from the unified config module
export { resolveAIConfig as getAIProviderConfig, validateAIConfig } from '../services/ai/config.js';

// Legacy export for backward compatibility
export type { AIProviderConfig } from '../services/ai/types.js';

// Universal chat completion request helper - deprecated, use callChatCompletion from aiClient
export async function callAICompletion(messages: Array<{ role: string; content: string }>, options: { temperature?: number; maxTokens?: number } = {}) {
  const { callChatCompletion } = await import('../services/ai/aiClient.js');
  const chatMessages = messages.map(m => ({
    role: m.role as 'system' | 'user' | 'assistant',
    content: m.content,
  }));
  return callChatCompletion(chatMessages, {
    temperature: options.temperature,
    maxTokens: options.maxTokens,
  });
}
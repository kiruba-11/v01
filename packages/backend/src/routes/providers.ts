import { Router, Request, Response } from 'express';
import { resolveAIConfig, getAIProviderConfig } from '../services/ai/config.js';
import { createLogger } from '../utils/logger.js';

const router = Router();
const logger = createLogger('providers');

/**
 * Returns detailed AI provider configuration including capabilities.
 * This endpoint allows the frontend to be aware of available providers, models, and capabilities.
 */
router.get('/config', (req: Request, res: Response) => {
  try {
    const config = getAIProviderConfig('chat');

    // Redact API key before sending to frontend
    res.json({
      providerName: config.providerName,
      model: config.model,
      baseUrl: config.baseUrl,
      provider: extractProviderType(config.providerName),
      capabilities: {
        supportsVision: config.providerName.includes('Claude') || config.providerName.includes('OpenAI') || config.providerName.includes('Gemini'),
        supportsSystemPrompt: true,
        supportsTemperature: true,
        supportsMaxTokens: true,
        supportsJsonMode: true,
        supportsStreaming: config.providerName.includes('OpenAI') || config.providerName.includes('Claude'),
      },
      defaults: {
        temperature: 0.3,
        maxTokens: 4000,
      }
    });
  } catch (error: any) {
    logger.error('Failed to get AI provider config', { error: error.message });
    res.status(500).json({ error: 'Failed to retrieve provider configuration' });
  }
});

/**
 * Returns the list of available AI providers based on configuration.
 * This helps the UI show which providers are available for selection.
 */
router.get('/available', (req: Request, res: Response) => {
  try {
    const providers: any[] = [];

    if (process.env.CUSTOM_AI_API_KEY || process.env.FREELLM_API_KEY || process.env.CUSTOM_AI_BASE_URL) {
      providers.push({
        id: 'freellmapi',
        name: 'FreeLLMAPI (OpenAI Compatible)',
        description: 'Free OpenAI-compatible API endpoint',
        model: process.env.CUSTOM_AI_MODEL || process.env.FREELLM_MODEL || process.env.AI_MODEL || 'gpt-3.5-turbo',
        baseUrl: process.env.CUSTOM_AI_BASE_URL || process.env.FREELLM_BASE_URL || 'https://api.freellmapi.com/v1',
        available: true,
      });
    }

    if (process.env.OLLAMA_BASE_URL || process.env.OLLAMA_MODEL) {
      providers.push({
        id: 'ollama',
        name: 'Ollama (Local)',
        description: 'Local AI models running on your machine',
        model: process.env.OLLAMA_MODEL || process.env.AI_MODEL || 'llama3:latest',
        baseUrl: process.env.OLLAMA_BASE_URL || 'http://localhost:11434/v1',
        available: true,
      });
    }

    if (process.env.ANTHROPIC_API_KEY) {
      providers.push({
        id: 'anthropic',
        name: 'Anthropic Claude',
        description: 'Claude 3.5 Sonnet and other Claude models',
        model: process.env.ANTHROPIC_MODEL || 'claude-3-5-sonnet-20241022',
        baseUrl: process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com/v1',
        available: true,
      });
    }

    if (process.env.OPENAI_API_KEY) {
      providers.push({
        id: 'openai',
        name: 'OpenAI',
        description: 'GPT-4o, GPT-4, and other OpenAI models',
        model: process.env.OPENAI_MODEL || 'gpt-4o',
        baseUrl: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
        available: true,
      });
    }

    if (process.env.NVIDIA_API_KEY) {
      providers.push({
        id: 'nvidia',
        name: 'NVIDIA AI',
        description: 'NIM models via NVIDIA AI Catalog',
        model: process.env.NVIDIA_MODEL || 'nvidia/llama-3.1-nemotron-70b-instruct',
        baseUrl: process.env.NVIDIA_BASE_URL || 'https://integrate.api.nvidia.com/v1',
        available: true,
      });
    }

    if (process.env.GEMINI_API_KEY) {
      providers.push({
        id: 'gemini',
        name: 'Google Gemini',
        description: 'Gemini 1.5 Pro and other Google models',
        model: process.env.GEMINI_MODEL || 'gemini-1.5-pro',
        baseUrl: process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai',
        available: true,
      });
    }

    if (process.env.OMNIROUTE_API_KEY) {
      providers.push({
        id: 'omniroute',
        name: 'OmniRoute',
        description: 'Universal AI provider routing',
        model: process.env.OMNIROUTE_MODEL || 'auto/best-chat',
        baseUrl: process.env.OMNIROUTE_BASE_URL || 'https://api.omniroute.ai/v1',
        available: true,
      });
    }

    // Generic OpenAI-compatible endpoint (LM Studio, vLLM, DeepSeek, Groq, etc.)
    if (process.env.CUSTOM_AI_API_KEY || process.env.CUSTOM_AI_BASE_URL) {
      providers.push({
        id: 'openai-compatible',
        name: 'OpenAI-Compatible',
        description: 'Custom endpoint (LM Studio, vLLM, DeepSeek, Groq, etc.)',
        model: process.env.CUSTOM_AI_MODEL || process.env.AI_MODEL || 'llama3:latest',
        baseUrl: process.env.CUSTOM_AI_BASE_URL || process.env.AI_BASE_URL || 'http://localhost:11434/v1',
        available: true,
      });
    }

    res.json({
      active: extractProviderType(getAIProviderConfig('chat').providerName),
      providers,
    });
  } catch (error: any) {
    logger.error('Failed to get available providers', { error: error.message });
    res.status(500).json({ error: 'Failed to retrieve providers list' });
  }
});

/**
 * Helper function to extract provider type from name
 */
function extractProviderType(name: string): string {
  if (name.includes('Claude')) return 'anthropic';
  if (name.includes('Ollama')) return 'ollama';
  if (name.includes('OmniRoute')) return 'omniroute';
  if (name.includes('NVIDIA')) return 'nvidia';
  if (name.includes('Gemini')) return 'gemini';
  if (name.includes('FreeLLMAPI') || name.includes('OpenAI Compatible')) return 'freellmapi';
  if (name.includes('OpenAI') || name.includes('GPT')) return 'openai';
  if (name.includes('Custom') || name.includes('Unauthenticated')) return 'openai-compatible';
  return 'unknown';
}

export default router;
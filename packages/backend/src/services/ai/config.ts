import { AIProviderConfig, AIProviderType } from './types.js';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger('ai-config');

export function resolveAIConfig(purpose: 'chat' | 'embedding' | 'vision' = 'chat'): AIProviderConfig {
  const envProvider = (process.env.AI_PROVIDER || '').toLowerCase() as AIProviderType;
  const envModel = purpose === 'embedding'
    ? (process.env.AI_EMBEDDING_MODEL || process.env.EMBEDDING_MODEL)
    : (process.env.AI_MODEL || process.env.MODEL);

  const apiKey = process.env.AI_API_KEY || process.env.API_KEY || '';
  const baseUrl = process.env.AI_BASE_URL || process.env.BASE_URL;

  // Determine provider: explicit AI_PROVIDER takes precedence, otherwise auto-detect from keys/env
  let provider: AIProviderType = envProvider;
  if (!provider) {
    if (process.env.ANTHROPIC_API_KEY) {
      provider = 'anthropic';
    } else if (process.env.OPENAI_API_KEY) {
      provider = 'openai';
    } else if (process.env.NVIDIA_API_KEY) {
      provider = 'nvidia';
    } else if (process.env.GEMINI_API_KEY) {
      provider = 'gemini';
    } else if (process.env.CUSTOM_AI_API_KEY || process.env.FREELLM_API_KEY || process.env.OMNIROUTE_API_KEY || process.env.OMNI_API_KEY) {
      provider = 'openai-compatible';
    } else if (process.env.OLLAMA_BASE_URL || process.env.OLLAMA_MODEL) {
      provider = 'ollama';
    } else if (process.env.AI_PROVIDER === 'omniroute' || process.env.OMNIROUTE_BASE_URL) {
      provider = 'omniroute';
    } else {
      provider = 'openai-compatible';
    }
  }

  switch (provider) {
    case 'openai-compatible':
    case 'freellmapi':
    case 'omniroute':
      return {
        provider: provider === 'omniroute' ? 'omniroute' : 'openai-compatible',
        apiKey: apiKey || process.env.CUSTOM_AI_API_KEY || process.env.FREELLM_API_KEY || process.env.OMNIROUTE_API_KEY || process.env.OMNI_API_KEY || '',
        baseUrl: baseUrl || process.env.CUSTOM_AI_BASE_URL || process.env.FREELLM_BASE_URL || process.env.OMNIROUTE_BASE_URL || 'https://api.omniroute.ai/v1',
        model: envModel || process.env.CUSTOM_AI_MODEL || process.env.FREELLM_MODEL || process.env.OMNIROUTE_MODEL || (purpose === 'embedding' ? 'text-embedding-3-small' : 'auto/best-chat'),
      };
    case 'ollama': {
      let ollamaBaseUrl = baseUrl || process.env.OLLAMA_BASE_URL || 'http://localhost:11434';
      // Ensure /v1 suffix for OpenAI-compatible API
      if (!ollamaBaseUrl.endsWith('/v1')) {
        ollamaBaseUrl = ollamaBaseUrl.replace(/\/+$/, '') + '/v1';
      }
      return {
        provider: 'ollama',
        apiKey: apiKey || process.env.OLLAMA_API_KEY || 'ollama',
        baseUrl: ollamaBaseUrl,
        model: envModel || process.env.OLLAMA_MODEL || (purpose === 'embedding' ? 'nomic-embed-text' : 'llama3'),
      };
    }
    case 'anthropic':
      return {
        provider: 'anthropic',
        apiKey: apiKey || process.env.ANTHROPIC_API_KEY || '',
        baseUrl: baseUrl || process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com/v1',
        model: envModel || process.env.ANTHROPIC_MODEL || 'claude-3-5-sonnet-20241022',
      };
    case 'openai':
      return {
        provider: 'openai',
        apiKey: apiKey || process.env.OPENAI_API_KEY || '',
        baseUrl: baseUrl || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
        model: envModel || process.env.OPENAI_MODEL || (purpose === 'embedding' ? 'text-embedding-3-small' : 'gpt-4o'),
      };
    case 'nvidia':
      return {
        provider: 'nvidia',
        apiKey: apiKey || process.env.NVIDIA_API_KEY || '',
        baseUrl: baseUrl || process.env.NVIDIA_BASE_URL || 'https://integrate.api.nvidia.com/v1',
        model: envModel || process.env.NVIDIA_MODEL || (purpose === 'embedding' ? 'nvidia/embed-qa-4' : 'nvidia/llama-3.1-nemotron-70b-instruct'),
      };
    case 'gemini':
      return {
        provider: 'gemini',
        apiKey: apiKey || process.env.GEMINI_API_KEY || '',
        baseUrl: baseUrl || process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai',
        model: envModel || process.env.GEMINI_MODEL || (purpose === 'embedding' ? 'text-embedding-004' : 'gemini-1.5-pro'),
      };
    case 'omniroute':
      return {
        provider: 'omniroute',
        apiKey: apiKey || process.env.OMNIROUTE_API_KEY || process.env.OMNI_API_KEY || '',
        baseUrl: baseUrl || process.env.OMNIROUTE_BASE_URL || 'https://api.omniroute.ai/v1',
        model: envModel || process.env.OMNIROUTE_MODEL || (purpose === 'embedding' ? 'text-embedding-3-small' : 'auto/best-chat'),
      };
    default:
      return {
        provider: 'openai-compatible',
        apiKey: apiKey || process.env.CUSTOM_AI_API_KEY || '',
        baseUrl: baseUrl || process.env.CUSTOM_AI_BASE_URL || 'http://localhost:11434/v1',
        model: envModel || process.env.CUSTOM_AI_MODEL || (purpose === 'embedding' ? 'nomic-embed-text' : 'llama3'),
      };
  }
}

/**
 * Get AI provider configuration with additional metadata for health checks
 * This matches the interface used by aiProvider.ts for backward compatibility
 */
export function getAIProviderConfig(purpose: 'chat' | 'embedding' | 'vision' = 'chat') {
  const config = purpose === 'vision'
    ? resolveVisionConfig()
    : resolveAIConfig(purpose as 'chat' | 'embedding');

  // Provider display names
  const providerNames: Record<string, string> = {
    'anthropic': 'Anthropic Claude',
    'openai': 'OpenAI',
    'nvidia': 'NVIDIA AI',
    'gemini': 'Google Gemini',
    'ollama': 'Ollama (Local)',
    'omniroute': 'OmniRoute',
    'openai-compatible': 'FreeLLMAPI (OpenAI Compatible)',
    'freellmapi': 'FreeLLMAPI (OpenAI Compatible)',
  };

  // Fallback provider name detection
  let providerName = providerNames[config.provider] || 'Default / Unauthenticated';
  if (purpose === 'vision') {
    providerName = config.provider === 'anthropic' ? 'Anthropic Claude' :
                   config.provider === 'openai' ? 'OpenAI (Vision)' :
                   config.provider === 'gemini' ? 'Google Gemini (Vision)' :
                   'Vision Provider';
  }

  // Check for explicit provider override
  const envProvider = (process.env.AI_PROVIDER || '').toLowerCase();
  if (envProvider && !providerNames[envProvider]) {
    // Custom provider name
    providerName = `Custom (${envProvider})`;
  }

  return {
    providerName,
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    model: config.model,
  };
}

/**
 * Resolve vision-specific AI configuration
 * Uses dedicated vision environment variables, falls back to chat config
 */
function resolveVisionConfig(): AIProviderConfig {
  // Try dedicated vision env vars first
  const visionProvider = (process.env.AI_VISION_PROVIDER || '').toLowerCase() as AIProviderType;
  const visionModel = process.env.AI_VISION_MODEL || process.env.VISION_MODEL;
  const visionApiKey = process.env.AI_VISION_API_KEY || process.env.VISION_API_KEY;
  const visionBaseUrl = process.env.AI_VISION_BASE_URL || process.env.VISION_BASE_URL;

  // If vision-specific config exists, use it
  if (visionProvider || visionModel || visionApiKey || visionBaseUrl) {
    let provider: AIProviderType = visionProvider || 'anthropic';

    switch (provider) {
      case 'anthropic':
        return {
          provider: 'anthropic',
          apiKey: visionApiKey || process.env.ANTHROPIC_API_KEY || '',
          baseUrl: visionBaseUrl || process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com/v1',
          model: visionModel || process.env.ANTHROPIC_VISION_MODEL || 'claude-3-5-sonnet-20241022',
        };
      case 'openai':
        return {
          provider: 'openai',
          apiKey: visionApiKey || process.env.OPENAI_API_KEY || '',
          baseUrl: visionBaseUrl || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
          model: visionModel || process.env.OPENAI_VISION_MODEL || 'gpt-4o',
        };
      case 'gemini':
        return {
          provider: 'gemini',
          apiKey: visionApiKey || process.env.GEMINI_API_KEY || '',
          baseUrl: visionBaseUrl || process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai',
          model: visionModel || process.env.GEMINI_VISION_MODEL || 'gemini-1.5-pro',
        };
      case 'openai-compatible':
      case 'freellmapi':
      case 'omniroute':
        return {
          provider: provider === 'omniroute' ? 'omniroute' : 'openai-compatible',
          apiKey: visionApiKey || process.env.CUSTOM_AI_API_KEY || process.env.FREELLM_API_KEY || process.env.OMNIROUTE_API_KEY || '',
          baseUrl: visionBaseUrl || process.env.CUSTOM_AI_BASE_URL || process.env.FREELLM_BASE_URL || process.env.OMNIROUTE_BASE_URL || 'https://api.omniroute.ai/v1',
          model: visionModel || process.env.CUSTOM_AI_MODEL || process.env.FREELLM_MODEL || process.env.OMNIROUTE_MODEL || 'auto',
        };
      case 'ollama': {
        let ollamaBaseUrl = visionBaseUrl || process.env.OLLAMA_BASE_URL || 'http://localhost:11434';
        if (!ollamaBaseUrl.endsWith('/v1')) {
          ollamaBaseUrl = ollamaBaseUrl.replace(/\/+$/, '') + '/v1';
        }
        return {
          provider: 'ollama',
          apiKey: visionApiKey || process.env.OLLAMA_API_KEY || 'ollama',
          baseUrl: ollamaBaseUrl,
          model: visionModel || process.env.OLLAMA_VISION_MODEL || 'llava',
        };
      }
    }
  }

  // Fall back to chat config (which has auto-detection logic)
  const chatConfig = resolveAIConfig('chat');

  // Map chat provider to vision-capable models
  const visionModelMap: Record<string, string> = {
    'anthropic': 'claude-3-5-sonnet-20241022',
    'openai': 'gpt-4o',
    'gemini': 'gemini-1.5-pro',
    'nvidia': 'nvidia/llama-3.1-nemotron-70b-instruct', // NVIDIA may not have vision
    'ollama': 'llava',
    'omniroute': 'auto',
    'openai-compatible': 'auto',
    'freellmapi': 'auto',
  };

  return {
    ...chatConfig,
    model: visionModelMap[chatConfig.provider] || chatConfig.model,
  };
}

/**
 * Get all supported provider types
 */
export function getSupportedProviders(): AIProviderType[] {
  return ['omniroute', 'ollama', 'nvidia', 'anthropic', 'openai', 'gemini', 'openai-compatible', 'freellmapi'];
}

/**
 * Validate AI provider configuration
 */
export function validateAIConfig(purpose: 'chat' | 'embedding' = 'chat'): { valid: boolean; error?: string } {
  const config = resolveAIConfig(purpose);

  if (config.provider === 'anthropic' && !config.apiKey) {
    return { valid: false, error: 'Anthropic API key is required (set ANTHROPIC_API_KEY)' };
  }

  if (config.provider === 'openai' && !config.apiKey) {
    return { valid: false, error: 'OpenAI API key is required (set OPENAI_API_KEY)' };
  }

  if (config.provider === 'nvidia' && !config.apiKey) {
    return { valid: false, error: 'NVIDIA API key is required (set NVIDIA_API_KEY)' };
  }

  if (config.provider === 'gemini' && !config.apiKey) {
    return { valid: false, error: 'Gemini API key is required (set GEMINI_API_KEY)' };
  }

  // Allow missing key for OpenAI-compatible if user will provide it at runtime
  logger.debug('AI API key not explicitly set, but provider may be self-hosted');

  return { valid: true };
}
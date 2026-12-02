export type AIProviderType = 'omniroute' | 'ollama' | 'nvidia' | 'anthropic' | 'openai' | 'gemini' | 'openai-compatible' | 'freellmapi' | 'auto';

export interface AIProviderConfig {
  provider: AIProviderType;
  apiKey: string;
  baseUrl: string;
  model: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  images?: ChatImage[];
}

export interface ChatImage {
  type: 'base64' | 'url';
  data: string; // base64 string or URL
  mimeType?: string; // e.g., 'image/jpeg', 'image/png'
}

export interface ChatOptions {
  temperature?: number;
  maxTokens?: number;
  model?: string;
  responseFormat?: 'text' | 'json_object';
}

export interface AIClient {
  chat(messages: ChatMessage[], options?: ChatOptions): Promise<string>;
  embed(text: string): Promise<number[]>;
}

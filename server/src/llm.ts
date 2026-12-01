import OpenAI from 'openai';
import { env } from './env.js';

/**
 * Shared OpenAI-compatible model client.
 * Ollama's local /v1/responses endpoint supports streaming and function tools.
 */
export const llm = new OpenAI({
  apiKey: env.modelApiKey,
  baseURL: env.modelBaseUrl,
  timeout: 360_000,
  maxRetries: 1,
});

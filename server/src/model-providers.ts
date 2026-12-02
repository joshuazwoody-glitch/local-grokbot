import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import OpenAI from 'openai';
import { db, now } from './db.js';
import { env } from './env.js';

export type ModelProviderId = 'ollama' | 'xai' | 'gemini' | 'openrouter' | 'deepseek';
export interface ModelProviderConfig { provider: ModelProviderId; model: string; baseURL: string; apiKey: string }

const defaults: Record<ModelProviderId, { model: string; baseURL: string }> = {
  ollama: { model: process.env.OLLAMA_MODEL ?? 'qwen3:4b', baseURL: process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434/v1' },
  xai: { model: process.env.XAI_MODEL ?? 'grok-4.7', baseURL: 'https://api.x.ai/v1' },
  gemini: { model: 'gemini-2.5-flash', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/' },
  openrouter: { model: 'openai/gpt-4o-mini', baseURL: 'https://openrouter.ai/api/v1' },
  deepseek: { model: 'deepseek-chat', baseURL: 'https://api.deepseek.com' },
};

function key() { return createHash('sha256').update(env.sessionSecret).digest(); }
function encrypt(value: string): string {
  if (!value) return '';
  const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join('.');
}
function decrypt(value: string): string {
  if (!value) return '';
  try {
    const [iv, tag, body] = value.split('.');
    const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8');
  } catch { return ''; }
}

function envKey(provider: ModelProviderId): string {
  if (provider === 'xai') return env.xaiKey;
  if (provider === 'ollama') return 'ollama';
  if (provider === 'gemini') return process.env.GEMINI_API_KEY ?? '';
  if (provider === 'openrouter') return process.env.OPENROUTER_API_KEY ?? '';
  return process.env.DEEPSEEK_API_KEY ?? '';
}

export function getModelFallbackProviders(userId: string): ModelProviderConfig[] {
  const primary = getModelProvider(userId);
  const candidates: ModelProviderConfig[] = [primary];
  // Only use backup providers whose credentials are already configured.
  // The selected provider's encrypted key remains the source of truth for it.
  for (const id of Object.keys(defaults) as ModelProviderId[]) {
    if (id === primary.provider || id === 'ollama') continue;
    const apiKey = envKey(id);
    if (apiKey) candidates.push({ provider: id, model: defaults[id].model, baseURL: defaults[id].baseURL, apiKey });
  }
  return candidates;
}

export function getModelProvider(userId: string): ModelProviderConfig {
  const row = db.prepare('SELECT provider, model, api_key_enc FROM model_provider_settings WHERE user_id=?').get(userId) as any;
  const provider = (row?.provider ?? env.modelProvider) as ModelProviderId;
  const preset = defaults[provider] ?? defaults.xai;
  return { provider, model: row?.model || (provider === env.modelProvider ? env.modelName : preset.model), baseURL: preset.baseURL, apiKey: decrypt(row?.api_key_enc ?? '') || envKey(provider) };
}

export function saveModelProvider(userId: string, provider: ModelProviderId, model: string, apiKey?: string, clearKey = false) {
  if (!(provider in defaults)) throw new Error('Unsupported model provider');
  const preset = defaults[provider];
  const current = db.prepare('SELECT provider, api_key_enc FROM model_provider_settings WHERE user_id=?').get(userId) as any;
  const currentKey = current?.provider === provider ? decrypt(current?.api_key_enc ?? '') : envKey(provider);
  const nextKey = clearKey ? '' : apiKey?.trim() ? apiKey.trim() : currentKey;
  if (provider !== 'ollama' && !nextKey && !envKey(provider)) throw new Error('Add an API key for this provider before saving');
  db.prepare('INSERT INTO model_provider_settings(user_id,provider,model,api_key_enc,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET provider=excluded.provider, model=excluded.model, api_key_enc=excluded.api_key_enc, updated_at=excluded.updated_at')
    .run(userId, provider, (model.trim() || preset.model).slice(0, 160), encrypt(nextKey), now());
}

export function modelProviderPublic(userId: string) {
  const c = getModelProvider(userId);
  return { provider: c.provider, model: c.model, keyConfigured: c.provider === 'ollama' || Boolean(c.apiKey), providers: Object.entries(defaults).map(([id, v]) => ({ id, defaultModel: v.model })) };
}

export async function testModelProvider(userId: string) {
  const c = getModelProvider(userId);
  if (!c.apiKey) throw new Error('No API key configured for this provider');
  const client = new OpenAI({ apiKey: c.apiKey, baseURL: c.baseURL, timeout: 15_000, maxRetries: 0 });
  const result = await client.chat.completions.create({ model: c.model, messages: [{ role: 'user', content: 'Reply with exactly: connection successful' }], max_tokens: 20 });
  return { ok: true, provider: c.provider, model: c.model, reply: result.choices[0]?.message?.content ?? '' };
}

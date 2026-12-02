import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import OpenAI from 'openai';
import { db, now } from './db.js';
import { env } from './env.js';

export type ModelProviderId = 'ollama' | 'xai' | 'gemini' | 'openrouter' | 'deepseek' | 'openai' | 'groq' | 'cerebras' | 'together' | 'fireworks' | 'mistral' | 'perplexity' | 'deepinfra' | 'novita' | 'siliconflow' | 'hyperbolic' | 'sambanova' | 'nvidia';
export interface ModelProviderConfig { provider: ModelProviderId; model: string; baseURL: string; apiKey: string }

const defaults: Record<ModelProviderId, { model: string; baseURL: string }> = {
  ollama: { model: process.env.OLLAMA_MODEL ?? 'qwen3:4b', baseURL: process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434/v1' },
  xai: { model: process.env.XAI_MODEL ?? 'grok-4.7', baseURL: 'https://api.x.ai/v1' },
  gemini: { model: 'gemini-2.5-flash', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/' },
  openrouter: { model: 'openai/gpt-4o-mini', baseURL: 'https://openrouter.ai/api/v1' },
  deepseek: { model: 'deepseek-chat', baseURL: 'https://api.deepseek.com' },
  openai: { model: 'gpt-4o-mini', baseURL: 'https://api.openai.com/v1' },
  groq: { model: 'llama-3.3-70b-versatile', baseURL: 'https://api.groq.com/openai/v1' },
  cerebras: { model: 'llama3.1-8b', baseURL: 'https://api.cerebras.ai/v1' },
  together: { model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', baseURL: 'https://api.together.xyz/v1' },
  fireworks: { model: 'accounts/fireworks/models/llama-v3p3-70b-instruct', baseURL: 'https://api.fireworks.ai/inference/v1' },
  mistral: { model: 'mistral-small-latest', baseURL: 'https://api.mistral.ai/v1' },
  perplexity: { model: 'sonar', baseURL: 'https://api.perplexity.ai' },
  deepinfra: { model: 'meta-llama/Meta-Llama-3.1-70B-Instruct', baseURL: 'https://api.deepinfra.com/v1/openai' },
  novita: { model: 'meta-llama/llama-3.1-70b-instruct', baseURL: 'https://api.novita.ai/v3/openai' },
  siliconflow: { model: 'Qwen/Qwen2.5-72B-Instruct', baseURL: 'https://api.siliconflow.com/v1' },
  hyperbolic: { model: 'meta-llama/Meta-Llama-3.1-70B-Instruct', baseURL: 'https://api.hyperbolic.xyz/v1' },
  sambanova: { model: 'Meta-Llama-3.3-70B-Instruct', baseURL: 'https://api.sambanova.ai/v1' },
  nvidia: { model: 'meta/llama-3.1-70b-instruct', baseURL: 'https://integrate.api.nvidia.com/v1' },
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
  const names: Partial<Record<ModelProviderId, string>> = { openrouter:'OPENROUTER_API_KEY', deepseek:'DEEPSEEK_API_KEY', openai:'OPENAI_API_KEY', groq:'GROQ_API_KEY', cerebras:'CEREBRAS_API_KEY', together:'TOGETHER_API_KEY', fireworks:'FIREWORKS_API_KEY', mistral:'MISTRAL_API_KEY', perplexity:'PERPLEXITY_API_KEY', deepinfra:'DEEPINFRA_API_KEY', novita:'NOVITA_API_KEY', siliconflow:'SILICONFLOW_API_KEY', hyperbolic:'HYPERBOLIC_API_KEY', sambanova:'SAMBANOVA_API_KEY', nvidia:'NVIDIA_API_KEY' };
  return names[provider] ? process.env[names[provider]!] ?? '' : '';
}

export function getModelFallbackProviders(userId: string): ModelProviderConfig[] {
  const primary = getModelProvider(userId);
  const candidates: ModelProviderConfig[] = [primary];
  // Prefer separately saved, encrypted fallback keys before environment backups.
  const saved = db.prepare('SELECT id, provider, model, api_key_enc FROM model_provider_keys WHERE user_id=? AND enabled=1 ORDER BY priority ASC, created_at ASC').all(userId) as any[];
  for (const row of saved) {
    const id = row.provider as ModelProviderId;
    if (id === primary.provider || !defaults[id]) continue;
    const apiKey = decrypt(row.api_key_enc);
    if (apiKey) candidates.push({ provider: id, model: row.model || defaults[id].model, baseURL: defaults[id].baseURL, apiKey });
  }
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
  return { provider: c.provider, model: c.model, keyConfigured: c.provider === 'ollama' || Boolean(c.apiKey), providers: Object.entries(defaults).map(([id, v]) => ({ id, defaultModel: v.model })), savedKeys: listModelProviderKeys(userId) };
}

export async function testModelProvider(userId: string) {
  const c = getModelProvider(userId);
  if (!c.apiKey) throw new Error('No API key configured for this provider');
  const client = new OpenAI({ apiKey: c.apiKey, baseURL: c.baseURL, timeout: 15_000, maxRetries: 0 });
  const result = await client.chat.completions.create({ model: c.model, messages: [{ role: 'user', content: 'Reply with exactly: connection successful' }], max_tokens: 20 });
  return { ok: true, provider: c.provider, model: c.model, reply: result.choices[0]?.message?.content ?? '' };
}


export function addModelProviderKey(userId: string, provider: ModelProviderId, model: string, apiKey: string) {
  if (!defaults[provider] || provider === 'ollama') throw new Error('Choose a supported cloud provider');
  const secret = apiKey.trim(); if (secret.length < 8 || secret.length > 4096) throw new Error('Enter a valid API key');
  const id = randomBytes(16).toString('hex');
  db.prepare('INSERT INTO model_provider_keys(id,user_id,provider,model,api_key_enc,enabled,priority,created_at) VALUES(?,?,?,?,?,1,100,?)').run(id,userId,provider,(model.trim() || defaults[provider].model).slice(0,160),encrypt(secret),now());
  return { id, provider, model: model.trim() || defaults[provider].model, maskedKey: '••••' + secret.slice(-4), enabled: true };
}
export function listModelProviderKeys(userId: string) {
  return (db.prepare('SELECT id,provider,model,api_key_enc,enabled,cooldown_until FROM model_provider_keys WHERE user_id=? ORDER BY priority,created_at').all(userId) as any[]).map(r => { const secret=decrypt(r.api_key_enc); return { id:r.id, provider:r.provider, model:r.model, maskedKey:secret ? '••••'+secret.slice(-4) : 'unavailable', enabled:Boolean(r.enabled), cooldownUntil:r.cooldown_until ?? null }; });
}
export function removeModelProviderKey(userId: string, id: string) { return db.prepare('DELETE FROM model_provider_keys WHERE user_id=? AND id=?').run(userId,id).changes > 0; }

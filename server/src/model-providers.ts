import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import OpenAI from 'openai';
import { db, now } from './db.js';
import { env } from './env.js';

export type ModelProviderId =
  | 'ollama' | 'xai' | 'gemini' | 'openrouter' | 'deepseek' | 'openai'
  | 'groq' | 'cerebras' | 'together' | 'fireworks' | 'mistral' | 'perplexity'
  | 'deepinfra' | 'novita' | 'siliconflow' | 'hyperbolic' | 'sambanova' | 'nvidia'
  | 'cloudflare' | 'zai' | 'requesty' | 'github' | 'cohere' | 'moonshot' | 'qwen';
export interface ModelProviderConfig {
  provider: ModelProviderId;
  model: string;
  baseURL: string;
  apiKey: string;
  keyId?: string;
}

const defaults: Record<ModelProviderId, { label: string; model: string; baseURL: string }> = {
  ollama: { label: 'Ollama · local', model: process.env.OLLAMA_MODEL ?? 'qwen3:4b', baseURL: process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434/v1' },
  xai: { label: 'xAI · Grok', model: process.env.XAI_MODEL ?? 'grok-4.7', baseURL: 'https://api.x.ai/v1' },
  gemini: { label: 'Google AI Studio · Gemini', model: 'gemini-2.5-flash', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/' },
  openrouter: { label: 'OpenRouter · free model router', model: 'openrouter/free', baseURL: 'https://openrouter.ai/api/v1' },
  deepseek: { label: 'DeepSeek', model: 'deepseek-chat', baseURL: 'https://api.deepseek.com' },
  openai: { label: 'OpenAI', model: 'gpt-4o-mini', baseURL: 'https://api.openai.com/v1' },
  groq: { label: 'Groq', model: 'openai/gpt-oss-120b', baseURL: 'https://api.groq.com/openai/v1' },
  cerebras: { label: 'Cerebras', model: 'gpt-oss-120b', baseURL: 'https://api.cerebras.ai/v1' },
  together: { label: 'Together AI', model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', baseURL: 'https://api.together.xyz/v1' },
  fireworks: { label: 'Fireworks AI', model: 'accounts/fireworks/models/llama-v3p3-70b-instruct', baseURL: 'https://api.fireworks.ai/inference/v1' },
  mistral: { label: 'Mistral AI', model: 'mistral-small-latest', baseURL: 'https://api.mistral.ai/openai/v1' },
  perplexity: { label: 'Perplexity', model: 'sonar', baseURL: 'https://api.perplexity.ai' },
  deepinfra: { label: 'DeepInfra', model: 'meta-llama/Meta-Llama-3.1-70B-Instruct', baseURL: 'https://api.deepinfra.com/v1/openai' },
  novita: { label: 'Novita AI', model: 'meta-llama/llama-3.1-70b-instruct', baseURL: 'https://api.novita.ai/v3/openai' },
  siliconflow: { label: 'SiliconFlow', model: 'Qwen/Qwen2.5-72B-Instruct', baseURL: 'https://api.siliconflow.com/v1' },
  hyperbolic: { label: 'Hyperbolic', model: 'meta-llama/Meta-Llama-3.1-70B-Instruct', baseURL: 'https://api.hyperbolic.xyz/v1' },
  sambanova: { label: 'SambaNova Cloud', model: 'Meta-Llama-3.3-70B-Instruct', baseURL: 'https://api.sambanova.ai/v1' },
  nvidia: { label: 'NVIDIA NIM', model: 'meta/llama-3.3-70b-instruct', baseURL: 'https://integrate.api.nvidia.com/v1' },
  cloudflare: { label: 'Cloudflare Workers AI', model: '@cf/deepseek-ai/deepseek-v4.1-flash-1017', baseURL: '' },
  zai: { label: 'Z.ai · GLM', model: 'glm-4.7', baseURL: 'https://api.z.ai/api/paas/v4' },
  requesty: { label: 'Requesty · model router', model: 'openai/gpt-4o', baseURL: 'https://router.requesty.ai/v1' },
  github: { label: 'GitHub Models', model: 'openai/gpt-4o', baseURL: 'https://models.github.ai/inference' },
  cohere: { label: 'Cohere', model: 'command-a-plus-05-2026', baseURL: 'https://api.cohere.ai/compatibility/v1' },
  moonshot: { label: 'Moonshot AI · Kimi', model: 'kimi-k2-0905-preview', baseURL: 'https://api.moonshot.ai/v1' },
  qwen: { label: 'Alibaba Cloud · Qwen', model: 'qwen-plus', baseURL: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' },
};

const providerIds = Object.keys(defaults) as ModelProviderId[];
export const isModelProviderId = (value: unknown): value is ModelProviderId => typeof value === 'string' && providerIds.includes(value as ModelProviderId);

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
  // Google AI Studio documents GEMINI_API_KEY; also accept Google's common GOOGLE_API_KEY alias.
  if (provider === 'gemini') return process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY ?? '';
  if (provider === 'ollama') return 'ollama';
  const names: Partial<Record<ModelProviderId, string>> = {
    gemini: 'GEMINI_API_KEY', openrouter: 'OPENROUTER_API_KEY', deepseek: 'DEEPSEEK_API_KEY',
    openai: 'OPENAI_API_KEY', groq: 'GROQ_API_KEY', cerebras: 'CEREBRAS_API_KEY',
    together: 'TOGETHER_API_KEY', fireworks: 'FIREWORKS_API_KEY', mistral: 'MISTRAL_API_KEY',
    perplexity: 'PERPLEXITY_API_KEY', deepinfra: 'DEEPINFRA_API_KEY', novita: 'NOVITA_API_KEY',
    siliconflow: 'SILICONFLOW_API_KEY', hyperbolic: 'HYPERBOLIC_API_KEY', sambanova: 'SAMBANOVA_API_KEY',
    nvidia: 'NVIDIA_API_KEY', cloudflare: 'CLOUDFLARE_API_TOKEN', zai: 'ZAI_API_KEY',
    requesty: 'REQUESTY_API_KEY', github: 'GITHUB_TOKEN', cohere: 'COHERE_API_KEY',
    moonshot: 'MOONSHOT_API_KEY', qwen: 'DASHSCOPE_API_KEY',
  };
  return names[provider] ? process.env[names[provider]!] ?? '' : '';
}
function providerBaseURL(provider: ModelProviderId, accountId?: string, storedBaseURL?: string): string {
  if (provider !== 'cloudflare') return defaults[provider].baseURL;
  const id = (accountId || '').trim() || process.env.CLOUDFLARE_ACCOUNT_ID || '';
  if (storedBaseURL && /^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/[a-f0-9]{32}\/ai\/v1$/i.test(storedBaseURL)) return storedBaseURL;
  if (!/^[a-f0-9]{32}$/i.test(id)) throw new Error('Cloudflare Workers AI needs your 32-character Cloudflare Account ID as well as its API token.');
  return 'https://api.cloudflare.com/client/v4/accounts/' + id + '/ai/v1';
}

export function getModelProvider(userId: string): ModelProviderConfig {
  const row = db.prepare('SELECT provider, model, api_key_enc, base_url FROM model_provider_settings WHERE user_id=?').get(userId) as any;
  const provider = (row?.provider ?? env.modelProvider) as ModelProviderId;
  const preset = defaults[provider] ?? defaults.xai;
  let apiKey = decrypt(row?.api_key_enc ?? '') || envKey(provider);
  let baseURL = preset.baseURL;
  let keyId: string | undefined;

  // A key already added to the pool can also be selected as the primary key.
  // Keep its id so successful requests clear its cooldown and failures back it off.
  if (!apiKey) {
    const saved = db.prepare('SELECT id, api_key_enc, base_url FROM model_provider_keys WHERE user_id=? AND provider=? AND enabled=1 AND (cooldown_until IS NULL OR cooldown_until<=?) ORDER BY priority,created_at LIMIT 1').get(userId, provider, now()) as any;
    if (saved) {
      apiKey = decrypt(saved.api_key_enc);
      keyId = saved.id;
      if (provider === 'cloudflare') baseURL = providerBaseURL(provider, undefined, saved.base_url);
    }
  }
  if (provider === 'cloudflare' && !baseURL) {
    baseURL = providerBaseURL(provider, process.env.CLOUDFLARE_ACCOUNT_ID, row?.base_url);
  } else if (provider === 'cloudflare' && row?.base_url) {
    baseURL = providerBaseURL(provider, process.env.CLOUDFLARE_ACCOUNT_ID, row.base_url);
  }
  return {
    provider,
    model: row?.model || (provider === env.modelProvider ? env.modelName : preset.model),
    baseURL,
    apiKey,
    ...(keyId ? { keyId } : {}),
  };
}

export function getModelFallbackProviders(userId: string): ModelProviderConfig[] {
  const primary = getModelProvider(userId);
  const candidates: ModelProviderConfig[] = [];
  // Do not keep retrying a pool key while its cooldown is active. A saved-key
  // primary is selected from healthy pool entries by getModelProvider().
  if (primary.apiKey || primary.provider === 'ollama') candidates.push(primary);
  const saved = db.prepare('SELECT id, provider, model, api_key_enc, base_url FROM model_provider_keys WHERE user_id=? AND enabled=1 AND (cooldown_until IS NULL OR cooldown_until<=?) ORDER BY priority ASC, created_at ASC').all(userId, now()) as any[];
  for (const row of saved) {
    const provider = row.provider as ModelProviderId;
    if (!defaults[provider] || provider === 'ollama') continue;
    const apiKey = decrypt(row.api_key_enc);
    if (!apiKey || (provider === primary.provider && apiKey === primary.apiKey)) continue;
    try {
      candidates.push({ provider, model: row.model || defaults[provider].model, baseURL: providerBaseURL(provider, undefined, row.base_url), apiKey, keyId: row.id });
    } catch (error) {
      console.warn('[models] skipping invalid provider endpoint', provider, error);
    }
  }
  for (const provider of providerIds) {
    if (provider === primary.provider) continue;
    const apiKey = envKey(provider);
    if (apiKey) {
      let baseURL = defaults[provider].baseURL;
      if (provider === 'cloudflare') {
        try { baseURL = providerBaseURL(provider, process.env.CLOUDFLARE_ACCOUNT_ID); } catch { continue; }
      }
      candidates.push({ provider, model: defaults[provider].model, baseURL, apiKey });
    }
  }
  const seen = new Set<string>();
  return candidates.filter((item) => {
    const fingerprint = item.provider + ':' + item.apiKey;
    if (seen.has(fingerprint)) return false;
    seen.add(fingerprint);
    return true;
  });
}

export function saveModelProvider(userId: string, provider: ModelProviderId, model: string, apiKey?: string, clearKey = false, accountId?: string) {
  if (!defaults[provider]) throw new Error('Unsupported model provider');
  const preset = defaults[provider];
  const current = db.prepare('SELECT provider, api_key_enc, base_url FROM model_provider_settings WHERE user_id=?').get(userId) as any;
  const currentKey = current?.provider === provider ? decrypt(current?.api_key_enc ?? '') : envKey(provider);
  const nextKey = clearKey ? '' : apiKey?.trim() ? apiKey.trim() : currentKey;
  const saved = !nextKey ? db.prepare('SELECT api_key_enc, base_url FROM model_provider_keys WHERE user_id=? AND provider=? AND enabled=1 ORDER BY priority,created_at LIMIT 1').get(userId, provider) as any : null;
  const effectiveKey = nextKey || (saved ? decrypt(saved.api_key_enc) : '');
  if (provider !== 'ollama' && !effectiveKey) throw new Error('Add an API key for this provider before saving');
  const baseURL = providerBaseURL(provider, accountId, saved?.base_url || current?.base_url);
  db.prepare('INSERT INTO model_provider_settings(user_id,provider,model,api_key_enc,base_url,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET provider=excluded.provider, model=excluded.model, api_key_enc=excluded.api_key_enc, base_url=excluded.base_url, updated_at=excluded.updated_at')
    .run(userId, provider, (model.trim() || preset.model).slice(0, 160), encrypt(nextKey), baseURL, now());
}

export function addModelProviderKey(userId: string, provider: ModelProviderId, model: string, apiKey: string, accountId?: string) {
  if (!defaults[provider] || provider === 'ollama') throw new Error('Choose a supported cloud chat provider');
  const secret = apiKey.trim();
  if (secret.length < 8 || secret.length > 4096) throw new Error('Enter a valid API key');
  const baseURL = providerBaseURL(provider, accountId);
  const id = randomBytes(16).toString('hex');
  const chosenModel = (model.trim() || defaults[provider].model).slice(0, 160);
  db.prepare('INSERT INTO model_provider_keys(id,user_id,provider,model,api_key_enc,base_url,enabled,priority,created_at) VALUES(?,?,?,?,?,?,1,100,?)').run(id,userId,provider,chosenModel,encrypt(secret),baseURL,now());
  return { id, provider, model: chosenModel, maskedKey: '••••' + secret.slice(-4), enabled: true };
}

export function listModelProviderKeys(userId: string) {
  return (db.prepare('SELECT id,provider,model,api_key_enc,enabled,cooldown_until,failures FROM model_provider_keys WHERE user_id=? ORDER BY priority,created_at').all(userId) as any[]).map((row) => {
    const secret = decrypt(row.api_key_enc);
    return { id: row.id, provider: row.provider, model: row.model, maskedKey: secret ? '••••' + secret.slice(-4) : 'unavailable', enabled: Boolean(row.enabled), cooldownUntil: row.cooldown_until ?? null, failures: row.failures ?? 0 };
  });
}

export function removeModelProviderKey(userId: string, id: string) {
  return db.prepare('DELETE FROM model_provider_keys WHERE user_id=? AND id=?').run(userId,id).changes > 0;
}

export function setModelProviderKeyEnabled(userId: string, id: string, enabled: boolean) {
  return db.prepare('UPDATE model_provider_keys SET enabled=?, cooldown_until=CASE WHEN ?=1 THEN NULL ELSE cooldown_until END WHERE user_id=? AND id=?').run(enabled ? 1 : 0, enabled ? 1 : 0, userId, id).changes > 0;
}

export function markModelProviderKeyResult(userId: string, config: ModelProviderConfig, ok: boolean, status = 0) {
  if (!config.keyId) return;
  if (ok) {
    db.prepare('UPDATE model_provider_keys SET failures=0,cooldown_until=NULL WHERE user_id=? AND id=?').run(userId,config.keyId);
    return;
  }
  const row = db.prepare('SELECT failures FROM model_provider_keys WHERE user_id=? AND id=?').get(userId,config.keyId) as any;
  if (!row) return;
  const failures = Math.min(Number(row.failures ?? 0) + 1, 8);
  const delay = status === 401 || status === 403 ? 15 * 60_000 : status === 429 ? 2 * 60_000 : Math.min(10 * 60_000, 30_000 * Math.pow(2, failures - 1));
  db.prepare('UPDATE model_provider_keys SET failures=?,cooldown_until=? WHERE user_id=? AND id=?').run(failures,now()+delay,userId,config.keyId);
}

export function modelProviderPublic(userId: string) {
  const config = getModelProvider(userId);
  return {
    provider: config.provider, model: config.model, keyConfigured: config.provider === 'ollama' || Boolean(config.apiKey),
    providers: providerIds.map((id) => ({ id, label: defaults[id].label, defaultModel: defaults[id].model })),
    savedKeys: listModelProviderKeys(userId),
  };
}

export async function testModelProvider(userId: string) {
  const config = getModelProvider(userId);
  try { const result = await testConfig(config); markModelProviderKeyResult(userId,config,true); return result; }
  catch (error: any) { markModelProviderKeyResult(userId,config,false,Number(error?.status ?? 0)); throw error; }
}
export async function testModelProviderKey(userId: string, id: string) {
  const row = db.prepare('SELECT id,provider,model,api_key_enc,base_url FROM model_provider_keys WHERE user_id=? AND id=?').get(userId,id) as any;
  if (!row) throw new Error('Provider key not found');
  const config: ModelProviderConfig = { provider: row.provider, model: row.model, apiKey: decrypt(row.api_key_enc), baseURL: providerBaseURL(row.provider, undefined, row.base_url), keyId: row.id };
  try { const result = await testConfig(config); markModelProviderKeyResult(userId,config,true); return result; }
  catch (error: any) { markModelProviderKeyResult(userId,config,false,Number(error?.status ?? 0)); throw error; }
}
async function testConfig(config: ModelProviderConfig) {
  if (!config.apiKey) throw new Error('No API key configured for this provider');
  const client = new OpenAI({ apiKey: config.apiKey, baseURL: config.baseURL, timeout: 15_000, maxRetries: 0 });
  const result = await client.chat.completions.create({ model: config.model, messages: [{ role: 'user', content: 'Reply with exactly: connection successful' }], max_tokens: 20 });
  return { ok: true, provider: config.provider, model: config.model, reply: result.choices[0]?.message?.content ?? '' };
}

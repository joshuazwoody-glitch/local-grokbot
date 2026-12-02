import type { Bot, ComputerState, LibraryFile, Memory, Routine, Skill, Task, Toolkit } from '@shared/types';
import { ApiError } from './api';

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'include',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = ((await res.json()) as { error?: string }).error ?? msg; } catch { /* not json */ }
    throw new ApiError(res.status, msg);
  }
  return res.json() as Promise<T>;
}

export interface BotSettingsBundle {
  memories: Memory[];
  skills: Skill[];
  routines: Routine[];
  tasks: Task[];
  memory: { lastConsolidatedAt: number | null; historyChars: number; compactAtChars: number; lastCompaction: { method: string; created_at: number } | null };
}

export interface LibraryListing { status: 'ok' | 'asleep' | 'error'; path: string; files: LibraryFile[]; error?: string }

export type ModelProviderId = 'ollama' | 'xai' | 'gemini' | 'openrouter' | 'deepseek' | 'openai' | 'groq' | 'cerebras' | 'together' | 'fireworks' | 'mistral' | 'perplexity' | 'deepinfra' | 'novita' | 'siliconflow' | 'hyperbolic' | 'sambanova' | 'nvidia' | 'cloudflare' | 'zai' | 'requesty' | 'github' | 'cohere' | 'moonshot' | 'qwen';
export interface ModelProviderSettings { provider: ModelProviderId; model: string; keyConfigured: boolean; providers: { id: ModelProviderId; label: string; defaultModel: string }[]; savedKeys: { id: string; provider: ModelProviderId; model: string; maskedKey: string; enabled: boolean; cooldownUntil: number | null; failures: number }[] }

export interface UpdateCheck { currentCommit: string; latestCommit: string; updateAvailable: boolean; branch: string; releaseNotes: string; checkedAt: string }

export interface RuntimeDiagnostics {
  checkedAt: number;
  checks: { name: string; status: 'ok' | 'warning' | 'error'; detail: string }[];
}

export interface ComputerDetails {
  computer: ComputerState;
  screens: { botId: string; screenId: string; lastUsedAt: number }[];
  hibernation: { idleMinutes: number; viewers: number; dryRun: boolean };
}

export type BotPatch = Partial<Pick<Bot, 'name' | 'label' | 'description' | 'instructions' | 'avatarShape' | 'avatarColor' | 'effort' | 'mode'>>;

export const configApi = {
  settings: (botId: string) => req<BotSettingsBundle>('GET', `/bots/${botId}/settings`),
  diagnostics: () => req<RuntimeDiagnostics>('GET', '/diagnostics'),
  checkUpdates: () => req<UpdateCheck>('GET', '/updates/check'),
  installUpdate: (commit: string) => req<{ ok: true; restarting?: boolean; upToDate?: boolean; latestCommit?: string }>('POST', '/updates/install', { commit }),
  modelProvider: () => req<ModelProviderSettings>('GET', '/model-provider'),
  addModelProviderKey: (body: { provider: ModelProviderId; model: string; apiKey: string; accountId?: string }) => req<{ key: unknown; savedKeys: ModelProviderSettings['savedKeys'] }>('POST', '/model-provider/keys', body),
  testModelProviderKey: (id: string) => req<{ ok: true; provider: ModelProviderId; model: string; reply: string }>('POST', `/model-provider/keys/${id}/test`),
  deleteModelProviderKey: (id: string) => req<{ ok: true }>('DELETE', `/model-provider/keys/${id}`),
  setModelProviderKeyEnabled: (id: string, enabled: boolean) => req<{ ok: true; savedKeys: ModelProviderSettings['savedKeys'] }>('PATCH', `/model-provider/keys/${id}`, { enabled }),
  saveModelProvider: (body: { provider: ModelProviderId; model: string; apiKey?: string; clearKey?: boolean; accountId?: string }) => req<ModelProviderSettings>('PUT', '/model-provider', body),
  testModelProvider: () => req<{ ok: true; provider: ModelProviderId; model: string; reply: string }>('POST', '/model-provider/test'),
  updateBot: (botId: string, p: BotPatch) => req<{ bot: Bot }>('PATCH', `/bots/${botId}`, p),
  deleteBot: (botId: string) => req<{ ok: true }>('DELETE', `/bots/${botId}`),
  makePrimary: (botId: string) => req<{ ok: true }>('POST', `/bots/${botId}/primary`),
  fresh: (botId: string) => req<{ ok: true }>('POST', `/bots/${botId}/fresh`),

  deleteMemory: (id: string) => req<{ ok: true }>('DELETE', `/memories/${id}`),

  createSkill: (botId: string, s: Pick<Skill, 'name' | 'description' | 'body'>) => req<{ skill: Skill }>('POST', `/bots/${botId}/skills`, s),
  updateSkill: (id: string, s: Partial<Pick<Skill, 'name' | 'description' | 'body'>>) => req<{ skill: Skill }>('PATCH', `/skills/${id}`, s),
  deleteSkill: (id: string) => req<{ ok: true }>('DELETE', `/skills/${id}`),

  setRoutine: (id: string, enabled: boolean) => req<{ routine: Routine }>('PATCH', `/routines/${id}`, { enabled }),
  runRoutine: (id: string) => req<{ ok: true }>('POST', `/routines/${id}/run`),
  deleteRoutine: (id: string) => req<{ ok: true }>('DELETE', `/routines/${id}`),

  tasks: () => req<{ tasks: Task[] }>('GET', '/tasks'),
  botTasks: (botId: string) => req<{ tasks: Task[] }>('GET', `/bots/${botId}/tasks`),

  files: (botId: string, path = '', wake = false) => req<LibraryListing>('GET', `/bots/${botId}/files?path=${encodeURIComponent(path)}${wake ? '&wake=1' : ''}`),
  downloadFile: (botId: string, path: string) => req<{ url: string }>('POST', `/bots/${botId}/files/download`, { path }),

  computerDetails: () => req<ComputerDetails>('GET', '/computer/details'),
  wake: () => req<{ computer: ComputerState }>('POST', '/computer/ensure'),
  sleep: () => req<{ computer: ComputerState }>('POST', '/computer/suspend'),
  resetScreen: (botId: string) => req<{ ok: true }>('POST', `/bots/${botId}/screen/reset`),

  policies: () => req<{ policies: { tool: string; mode: string }[] }>('GET', '/policies'),
  deletePolicy: (tool: string) => req<{ ok: true }>('DELETE', `/policies/${encodeURIComponent(tool)}`),

  connectedApps: () => req<{ connectedApps?: Toolkit[]; connected: string[] }>('GET', '/apps?limit=1'),
  logout: () => req<{ ok: true }>('POST', '/auth/logout'),
};

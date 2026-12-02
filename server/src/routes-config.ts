import { Hono } from 'hono';
import { db, now } from './db.js';
import { env } from './env.js';
import { modelProviderPublic, saveModelProvider, testModelProvider, testModelProviderKey, addModelProviderKey, listModelProviderKeys, removeModelProviderKey, setModelProviderKeyEnabled, isModelProviderId, type ModelProviderId } from './model-providers.js';
import './db-config.js';
import { newId } from './lib/ids.js';
import { hub } from './lib/hub.js';
import { requireUser, type AuthVars } from './lib/auth.js';
import { allLive, getBotRow, listRoutines, listTasks } from './store.js';
import { BOX_ROOT, chromeProfilePattern, computerState, ensureComputer, linkLegacyBoxRoot } from './computer.js';
import { orgo } from './orgo.js';
import { runInBotQueue } from './agent/loop.js';
import { browserClickAt, browserNavigate, browserPressKey, browserScreen, browserTypeFocused } from './local-browser.js';
import { beginUpdate, checkForUpdate } from './update.js';
import { resetLocalDesktop, localDesktopShell } from './local-desktop.js';
import { consolidateBot, historySize, maybeCompact, memoryConfig } from './agent/memory.js';
import { idleConfig, viewerCount } from './idle.js';
import { loadHistory } from './store.js';
import type { LibraryFile, Memory, Skill } from './types.js';

/**
 * Bot settings, skills, library, computer controls and memory maintenance.
 * Mounted next to routes.ts in index.ts; every path here needs a signed-in user.
 */
export const configApi = new Hono<AuthVars>();

for (const p of ['/bots/*', '/skills/*', '/computer/*', '/diagnostics', '/model-provider*', '/updates/*']) configApi.use(p, requireUser);

const ownBot = (userId: string, id: string) => {
  const b = getBotRow(id);
  return b && b.user_id === userId ? b : null;
};

const toMemory = (m: any): Memory => ({ id: m.id, botId: m.bot_id, text: m.text, createdAt: m.created_at, source: m.source === 'learned' ? 'learned' : 'chat' });
const toSkill = (s: any): Skill => ({ id: s.id, botId: s.bot_id, name: s.name, description: s.description ?? '', body: s.body, createdAt: s.created_at, updatedAt: s.updated_at ?? s.created_at });
const listSkills = (botId: string) => (db.prepare('SELECT * FROM skills WHERE bot_id=? ORDER BY created_at ASC').all(botId) as any[]).map(toSkill);

// ---------- settings bundle ----------

// ---------- local runtime diagnostics ----------

configApi.get('/diagnostics', async (c) => {
  const checks: { name: string; status: 'ok' | 'warning' | 'error'; detail: string }[] = [];
  try {
    const integrity = db.pragma('quick_check') as any[];
    checks.push({ name: 'Local database', status: integrity[0]?.quick_check === 'ok' ? 'ok' : 'error', detail: integrity[0]?.quick_check ?? 'No integrity result' });
  } catch (e: any) {
    checks.push({ name: 'Local database', status: 'error', detail: String(e?.message ?? e).slice(0, 160) });
  }
  if (env.modelProvider === 'ollama') {
    try {
      const base = new URL(env.modelBaseUrl);
      base.pathname = '/api/tags';
      base.search = '';
      const response = await fetch(base, { signal: AbortSignal.timeout(2500) });
      if (!response.ok) checks.push({ name: 'Ollama', status: 'error', detail: `Ollama returned HTTP ${response.status}` });
      else {
        const payload = await response.json() as { models?: { name?: string }[] };
        const names = (payload.models ?? []).map((m) => m.name).filter(Boolean) as string[];
        const found = names.some((name) => name === env.modelName || name.startsWith(`${env.modelName}:`));
        checks.push({ name: 'Ollama', status: 'ok', detail: `Connected · ${names.length} model(s) installed` });
        checks.push({ name: 'Selected model', status: found ? 'ok' : 'warning', detail: found ? env.modelName : `${env.modelName} not found in Ollama's installed models` });
      }
    } catch (e: any) {
      checks.push({ name: 'Ollama', status: 'error', detail: e?.name === 'TimeoutError' ? 'Timed out after 2.5 seconds' : 'Could not reach the configured Ollama server' });
    }
  } else {
    checks.push({ name: 'Model provider', status: env.xaiKey ? 'ok' : 'error', detail: env.xaiKey ? `xAI configured · ${env.xaiModel}` : 'XAI_API_KEY is missing' });
  }
  checks.push({ name: 'Connected apps', status: env.composioKey ? 'ok' : 'warning', detail: env.composioKey ? 'Composio is configured' : 'Composio is not configured; app integrations are unavailable' });
  checks.push({ name: 'Bot desktop', status: env.orgoKey ? 'ok' : 'warning', detail: env.orgoKey ? 'Orgo desktop service is configured' : 'Full desktop control is not enabled in this local setup' });
  return c.json({ checkedAt: now(), checks });
});

configApi.get('/model-provider', (c) => c.json(modelProviderPublic(c.get('user').id)));
configApi.post('/model-provider/keys', async (c) => { const body = await c.req.json().catch(() => ({})) as any; try { if (!isModelProviderId(body.provider)) return c.json({ error: 'Choose a supported provider' }, 400); const key = addModelProviderKey(c.get('user').id, body.provider, String(body.model ?? ''), String(body.apiKey ?? ''), String(body.accountId ?? '')); return c.json({ key, savedKeys: listModelProviderKeys(c.get('user').id) }, 201); } catch (e: any) { return c.json({ error: e?.message ?? 'Could not add provider key' }, 400); } });
configApi.post('/model-provider/keys/:id/test', async (c) => { try { return c.json(await testModelProviderKey(c.get('user').id, c.req.param('id'))); } catch (e: any) { return c.json({ error: e?.message ?? 'Provider test failed' }, 502); } });
configApi.delete('/model-provider/keys/:id', (c) => { const ok = removeModelProviderKey(c.get('user').id, c.req.param('id')); return ok ? c.json({ ok: true }) : c.json({ error: 'Provider key not found' }, 404); });
configApi.patch('/model-provider/keys/:id', async (c) => { const body = await c.req.json().catch(() => ({})) as any; if (typeof body.enabled !== 'boolean') return c.json({ error: 'enabled must be true or false' }, 400); const ok = setModelProviderKeyEnabled(c.get('user').id, c.req.param('id'), body.enabled); return ok ? c.json({ ok: true, savedKeys: listModelProviderKeys(c.get('user').id) }) : c.json({ error: 'Provider key not found' }, 404); });

configApi.put('/model-provider', async (c) => {
  const body = await c.req.json().catch(() => ({})) as any;
  if (!isModelProviderId(body.provider)) return c.json({ error: 'Choose a supported provider' }, 400);
  try {
    saveModelProvider(c.get('user').id, body.provider as ModelProviderId, String(body.model ?? ''), typeof body.apiKey === 'string' ? body.apiKey : undefined, body.clearKey === true, String(body.accountId ?? ''));
    return c.json(modelProviderPublic(c.get('user').id));
  } catch (e: any) { return c.json({ error: e?.message ?? 'Could not save provider settings' }, 400); }
});

configApi.get('/updates/check', async (c) => {
  try { return c.json(await checkForUpdate()); }
  catch (e: any) { return c.json({ error: e?.message ?? 'Could not check GitHub for updates' }, 502); }
});

configApi.post('/updates/install', async (c) => {
  const body = await c.req.json().catch(() => ({})) as any;
  const busyBots = allLive(c.get('user').id).filter((state) => state.isRunning || state.awaiting);
  if (busyBots.length) return c.json({ error: `Wait for ${busyBots.length} Bot task(s) to finish before updating. Your active work has not been interrupted.` }, 409);
  try {
    const latest = await checkForUpdate();
    if (!latest.updateAvailable) return c.json({ ok: true, upToDate: true, latestCommit: latest.latestCommit });
    if (body.commit !== latest.latestCommit) return c.json({ error: 'The GitHub version changed since the last check. Check for updates again.' }, 409);
    const result = beginUpdate(latest.latestCommit);
    return c.json({ ...result, latestCommit: latest.latestCommit });
  } catch (e: any) { return c.json({ error: e?.message ?? 'Could not start the update' }, 400); }
});

configApi.post('/model-provider/test', async (c) => {
  try { return c.json(await testModelProvider(c.get('user').id)); }
  catch (e: any) { return c.json({ error: e?.message ?? 'Provider connection failed' }, 502); }
});

configApi.get('/bots/:id/settings', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const memories = (db.prepare('SELECT * FROM memories WHERE bot_id=? ORDER BY created_at DESC').all(b.id) as any[]).map(toMemory);
  const job = db.prepare('SELECT last_consolidated_at, last_result FROM memory_jobs WHERE bot_id=?').get(b.id) as any;
  const lastCompaction = db.prepare('SELECT method, items_before, items_after, chars_before, chars_after, created_at FROM compactions WHERE bot_id=? ORDER BY id DESC LIMIT 1').get(b.id) as any;
  return c.json({
    memories,
    skills: listSkills(b.id),
    routines: listRoutines(b.id),
    tasks: listTasks(b.id),
    memory: {
      lastConsolidatedAt: job?.last_consolidated_at ?? null,
      historyChars: historySize(b.id, loadHistory(b.id)),
      compactAtChars: memoryConfig.compactChars,
      lastCompaction: lastCompaction ?? null,
    },
  });
});

// ---------- portable Bot backup ----------

configApi.get('/bots/:id/export', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const rows = db.prepare('SELECT generation, seq, kind, body, created_at FROM rows WHERE bot_id=? ORDER BY generation ASC, seq ASC').all(b.id) as any[];
  const payload = {
    format: 'local-grokbot-bot-export', version: 1, exportedAt: new Date().toISOString(),
    bot: { id: b.id, name: b.name, label: b.label, description: b.description, instructions: b.instructions, avatarShape: b.avatar_shape, avatarColor: b.avatar_color, mode: b.mode, effort: b.effort, voice: b.voice, voiceSpeed: b.voice_speed, voiceLanguage: b.voice_language },
    conversations: rows.map((r) => ({ generation: r.generation, sequence: r.seq, kind: r.kind, body: JSON.parse(r.body), createdAt: r.created_at })),
    memories: db.prepare('SELECT text, created_at AS createdAt FROM memories WHERE bot_id=? ORDER BY created_at ASC').all(b.id),
    skills: db.prepare('SELECT name, description, body, created_at AS createdAt, updated_at AS updatedAt FROM skills WHERE bot_id=? ORDER BY created_at ASC').all(b.id),
    routines: db.prepare('SELECT name, prompt, schedule, timezone, enabled, created_at AS createdAt FROM routines WHERE bot_id=? ORDER BY created_at ASC').all(b.id),
    tasks: db.prepare('SELECT title, state, note, created_at AS createdAt, updated_at AS updatedAt FROM tasks WHERE bot_id=? ORDER BY created_at ASC').all(b.id),
  };
  const filename = `${String(b.name).replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '').slice(0, 48) || 'bot'}-backup.json`;
  c.header('Content-Disposition', `attachment; filename="${filename}"`);
  c.header('Cache-Control', 'no-store');
  return c.json(payload);
});

// ---------- per-Bot local browser desktop (separate Chrome profile per Bot) ----------

configApi.get('/bots/:id/local-screen', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  try { return c.json(await browserScreen(b.id)); }
  catch (e: any) { return c.json({ error: e?.message ?? 'Local browser is unavailable' }, 503); }
});

configApi.post('/bots/:id/local-screen/navigate', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const body = await c.req.json().catch(() => ({})) as any;
  try { await browserNavigate(b.id, String(body.url ?? '')); return c.json(await browserScreen(b.id)); }
  catch (e: any) { return c.json({ error: e?.message ?? 'Could not navigate' }, 400); }
});

configApi.post('/bots/:id/local-screen/click', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const body = await c.req.json().catch(() => ({})) as any;
  try { await browserClickAt(b.id, Number(body.x), Number(body.y)); return c.json({ ok: true }); }
  catch (e: any) { return c.json({ error: e?.message ?? 'Could not click' }, 400); }
});

configApi.post('/bots/:id/local-screen/type', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const body = await c.req.json().catch(() => ({})) as any;
  try { await browserTypeFocused(b.id, String(body.text ?? '')); return c.json({ ok: true }); }
  catch (e: any) { return c.json({ error: e?.message ?? 'Could not type' }, 400); }
});

configApi.post('/bots/:id/local-screen/key', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const body = await c.req.json().catch(() => ({})) as any;
  try { await browserPressKey(b.id, String(body.key ?? '')); return c.json({ ok: true }); }
  catch (e: any) { return c.json({ error: e?.message ?? 'Could not press key' }, 400); }
});

// ---------- skills ----------

function cleanSkill(p: any, partial = false): { name?: string; description?: string; body?: string } | string {
  const out: { name?: string; description?: string; body?: string } = {};
  if (p.name !== undefined || !partial) {
    const name = String(p.name ?? '').trim();
    if (!name) return 'Give the skill a name';
    out.name = name.slice(0, 80);
  }
  if (p.body !== undefined || !partial) {
    const body = String(p.body ?? '').trim();
    if (!body) return 'Write the steps for this skill';
    out.body = body.slice(0, 20_000);
  }
  if (p.description !== undefined) out.description = String(p.description).trim().slice(0, 300);
  return out;
}

configApi.get('/bots/:id/skills', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  return b ? c.json({ skills: listSkills(b.id) }) : c.json({ error: 'not found' }, 404);
});

configApi.post('/bots/:id/skills', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const s = cleanSkill(await c.req.json().catch(() => ({})));
  if (typeof s === 'string') return c.json({ error: s }, 400);
  const id = newId('skl');
  db.prepare('INSERT INTO skills(id,bot_id,name,body,description,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run(id, b.id, s.name, s.body, s.description ?? '', now(), now());
  return c.json({ skill: toSkill(db.prepare('SELECT * FROM skills WHERE id=?').get(id)) });
});

const ownSkill = (userId: string, id: string) =>
  db.prepare('SELECT s.* FROM skills s JOIN bots b ON b.id=s.bot_id WHERE s.id=? AND b.user_id=?').get(id, userId) as any;

configApi.patch('/skills/:id', async (c) => {
  const cur = ownSkill(c.get('user').id, c.req.param('id'));
  if (!cur) return c.json({ error: 'not found' }, 404);
  const s = cleanSkill(await c.req.json().catch(() => ({})), true);
  if (typeof s === 'string') return c.json({ error: s }, 400);
  db.prepare('UPDATE skills SET name=?, body=?, description=?, updated_at=? WHERE id=?').run(s.name ?? cur.name, s.body ?? cur.body, s.description ?? cur.description ?? '', now(), cur.id);
  return c.json({ skill: toSkill(db.prepare('SELECT * FROM skills WHERE id=?').get(cur.id)) });
});

configApi.delete('/skills/:id', (c) => {
  const cur = ownSkill(c.get('user').id, c.req.param('id'));
  if (!cur) return c.json({ error: 'not found' }, 404);
  db.prepare('DELETE FROM skills WHERE id=?').run(cur.id);
  return c.json({ ok: true });
});

// ---------- memory maintenance ----------

/** Run consolidation now instead of waiting for the idle window. */
configApi.post('/bots/:id/memories/consolidate', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  try {
    return c.json(await consolidateBot(b.id));
  } catch (e: any) {
    return c.json({ error: e?.message ?? String(e) }, 502);
  }
});

/** Compact the stored history now (inside the bot's queue). `force` compacts even under the threshold. */
configApi.post('/bots/:id/compact', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const force = c.req.query('force') === '1';
  const before = loadHistory(b.id).length;
  const after = await runInBotQueue(b.id, async () => (await maybeCompact(b.id, loadHistory(b.id), { force })).length);
  return c.json({ itemsBefore: before, itemsAfter: after, compacted: after !== before });
});

// ---------- library: files under BOX_ROOT/files/<botId> on the bot's computer ----------

const LIB_ROOT = `${BOX_ROOT}/files`;

function safeRel(p: string | undefined): string | null {
  const rel = (p ?? '').replace(/^\/+|\/+$/g, '');
  if (!rel) return '';
  if (rel.split('/').some((s) => !s || s === '.' || s === '..') || /[\0\n\r]/.test(rel)) return null;
  return rel;
}

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Parse `ls -la --time-style=+%s` output. */
export function parseLs(out: string): LibraryFile[] {
  const files: LibraryFile[] = [];
  for (const line of out.split('\n')) {
    const m = line.match(/^([-dlcbps])\S*\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(\d+)\s+(.+)$/);
    if (!m) continue;
    let name = m[4];
    if (m[1] === 'l') name = name.replace(/ -> .*$/, '');
    if (name === '.' || name === '..') continue;
    files.push({ name, size: Number(m[2]), modifiedAt: Number(m[3]) * 1000, isDir: m[1] === 'd' });
  }
  return files.sort((a, b) => Number(b.isDir) - Number(a.isDir) || b.modifiedAt - a.modifiedAt);
}

/** The bot's computer id if it is awake (or `wake` is set), plus the bot's leased screen if it has one. */
async function boxFor(userId: string, botId: string, wake: boolean): Promise<{ computerId: string; screenId?: string } | null> {
  const comp = db.prepare('SELECT orgo_id, status FROM computers WHERE user_id=?').get(userId) as any;
  let computerId: string | null = comp?.status === 'running' ? comp.orgo_id : null;
  if (!computerId && wake) computerId = await ensureComputer(userId);
  if (!computerId) return null;
  // Local WSL desktops are not Orgo computers. Never send their synthetic ID to Orgo's API.
  if (computerId.startsWith('local:')) return { computerId };
  await linkLegacyBoxRoot(computerId);
  // Use the bot's own screen when it has one; never lease (and evict) a screen just to list files.
  const scr = db.prepare('SELECT screen_id FROM screens WHERE bot_id=?').get(botId) as any;
  return { computerId, screenId: scr?.screen_id };
}

configApi.get('/bots/:id/files', async (c) => {
  const user = c.get('user');
  const b = ownBot(user.id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const rel = safeRel(c.req.query('path'));
  if (rel === null) return c.json({ error: 'bad path' }, 400);
  try {
    const box = await boxFor(user.id, b.id, c.req.query('wake') === '1');
    if (!box) return c.json({ status: 'asleep', path: rel, files: [] });
    if (box.computerId.startsWith('local:')) {
      const r = await localDesktopShell(b.id, `mkdir -p "$HOME/Documents" && ls -la --time-style=+%s "$HOME/Documents"${rel ? `/${rel.split('/').map(shq).join('/')}` : ''}`, 30);
      if (r.exit_code !== 0) return c.json({ status: 'error', path: rel, files: [], error: r.output.slice(0, 300) });
      return c.json({ status: 'ok', path: rel, files: parseLs(r.output) });
    }
    const dir = `${LIB_ROOT}/${b.id}${rel ? `/${rel}` : ''}`;
    const r = await orgo.bash(box.computerId, box.screenId, `mkdir -p ${shq(`${LIB_ROOT}/${b.id}`)} && ls -la --time-style=+%s ${shq(dir)} 2>&1`, 30);
    if (r.exit_code !== 0) return c.json({ status: 'error', path: rel, files: [], error: (r.output ?? '').slice(0, 300) });
    return c.json({ status: 'ok', path: rel, files: parseLs(r.output ?? '') });
  } catch (e: any) {
    return c.json({ status: 'error', path: rel, files: [], error: String(e?.message ?? e).slice(0, 300) });
  }
});

configApi.post('/bots/:id/files/download', async (c) => {
  const user = c.get('user');
  const b = ownBot(user.id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const { path } = await c.req.json<{ path: string }>().catch(() => ({ path: '' }));
  const rel = safeRel(path);
  if (!rel) return c.json({ error: 'bad path' }, 400);
  try {
    const box = await boxFor(user.id, b.id, true);
    if (!box) return c.json({ error: 'computer unavailable' }, 409);
    const r: any = await orgo.exportFile(box.computerId, `${LIB_ROOT}/${b.id}/${rel}`);
    const url = r?.url ?? r?.file?.url ?? r?.download_url;
    if (!url) return c.json({ error: 'export returned no link' }, 502);
    return c.json({ url });
  } catch (e: any) {
    return c.json({ error: String(e?.message ?? e).slice(0, 300) }, 502);
  }
});

// ---------- computer: screens, reset, hibernation ----------

configApi.get('/computer/details', (c) => {
  const userId = c.get('user').id;
  const leases = db.prepare('SELECT bot_id, screen_id, last_used_at FROM screens WHERE user_id=? ORDER BY last_used_at DESC').all(userId) as any[];
  return c.json({
    computer: computerState(userId),
    screens: leases.map((l) => ({ botId: l.bot_id, screenId: l.screen_id, lastUsedAt: l.last_used_at })),
    hibernation: { idleMinutes: idleConfig.idleMin, viewers: viewerCount(userId), dryRun: idleConfig.dryRun },
  });
});

/** Give a bot a clean screen: close its windows (default screen) or destroy its extra screen so a fresh one is made next time. */
configApi.post('/bots/:id/screen/reset', async (c) => {
  const user = c.get('user');
  const b = ownBot(user.id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const lease = db.prepare('SELECT screen_id FROM screens WHERE bot_id=?').get(b.id) as any;
  if (!lease) return c.json({ ok: true, note: 'no screen yet' });
  if (!env.orgoKey && env.localDesktopEnabled) {
    try {
      await resetLocalDesktop(b.id);
      db.prepare('DELETE FROM screens WHERE bot_id=?').run(b.id);
      hub.emit(user.id, { type: 'computer', state: computerState(user.id) });
      return c.json({ ok: true, note: 'desktop restarted; Bot files and browser profile preserved' });
    } catch (e: any) {
      return c.json({ error: String(e?.message ?? e).slice(0, 300) }, 502);
    }
  }
  const comp = db.prepare("SELECT orgo_id FROM computers WHERE user_id=? AND status='running'").get(user.id) as any;
  if (!comp?.orgo_id) return c.json({ error: 'Wake the computer first' }, 409);
  const profile = `${BOX_ROOT}/profiles/${b.id}`;
  try {
    await linkLegacyBoxRoot(comp.orgo_id);
    await orgo.bash(comp.orgo_id, undefined, `pkill -f ${shq(chromeProfilePattern(b.id))}; rm -f ${shq(profile)}/Singleton*; echo ok`, 30).catch(() => null);
    if (lease.screen_id !== 'default') {
      await orgo.deleteScreen(comp.orgo_id, lease.screen_id).catch((e) => console.warn('[computer] delete screen', e?.message));
      db.prepare('DELETE FROM screens WHERE bot_id=?').run(b.id);
    }
    console.log(`[computer] reset screen ${lease.screen_id} for bot ${b.id}`);
    hub.emit(user.id, { type: 'computer', state: computerState(user.id) });
    return c.json({ ok: true, screenId: lease.screen_id });
  } catch (e: any) {
    return c.json({ error: String(e?.message ?? e).slice(0, 300) }, 502);
  }
});

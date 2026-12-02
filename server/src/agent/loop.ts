import { db, now } from '../db.js';
import { env } from '../env.js';
import { llm } from '../llm.js';
import OpenAI from 'openai';
import { getModelFallbackProviders, markModelProviderKeyResult, type ModelProviderConfig } from '../model-providers.js';
import { newId, sha256 } from '../lib/ids.js';
import { hub } from '../lib/hub.js';
import { appendHistory, appendRow, emitBot, getBotRow, getRow, loadHistory, setLive, updateRow } from '../store.js';
import type { MessageBody, ToolCallBody } from '../types.js';
import { composioTools, toolkitInfo } from '../composio.js';
import { systemPrompt } from './prompt.js';
import { repairHistory } from './history.js';
import { maybeCompact, noteUsage } from './memory.js';
import { activityFor, functionSchemas, humanizeSlug, policyFor, runComposioTool, toolMap, type ToolCtx, type ToolResult } from './tools.js';

export type Trigger =
  | { type: 'user'; text: string }
  | { type: 'routine'; routineId: string; name: string; prompt: string }
  | { type: 'bot'; fromBotId: string; fromName: string; text: string; depth: number }
  | { type: 'system'; text: string }
  | { type: 'resume' };

interface PendingState {
  /** function_call items still to process, in order. */
  calls: { call_id: string; name: string; arguments: string; rowSeq: number }[];
  /** outputs already produced for this batch. */
  outputs: any[];
  approvalId: string;
  depth: number;
}

const MAX_STEPS = 60;
const KEEP_IMAGES = 3;

// ---------- per-bot serial queue ----------

const queues = new Map<string, Promise<void>>();
const aborts = new Map<string, AbortController>();

export function enqueue(botId: string, trigger: Trigger) {
  const prev = queues.get(botId) ?? Promise.resolve();
  const next = prev.then(() => runTurn(botId, trigger)).catch((e) => console.error('[agent] turn failed', botId, e));
  queues.set(botId, next);
  next.finally(() => { if (queues.get(botId) === next) queues.delete(botId); });
}

export function interrupt(botId: string) {
  aborts.get(botId)?.abort();
}

/** Run a job in the bot's serial queue, after any running turn (e.g. a manual compaction). */
export function runInBotQueue<T>(botId: string, job: () => Promise<T>): Promise<T> {
  const prev = queues.get(botId) ?? Promise.resolve();
  const result = prev.then(job);
  const next = result.then(() => {}, () => {});
  queues.set(botId, next);
  next.finally(() => { if (queues.get(botId) === next) queues.delete(botId); });
  return result;
}

export const isBotBusy = (botId: string) => queues.has(botId);

function enqueueBotMessage(fromBotId: string, toBotId: string, text: string, depth: number) {
  const from = getBotRow(fromBotId);
  appendRow(toBotId, 'message', { type: 'message', role: 'user', text, from: { kind: 'bot', id: fromBotId, name: from.name } });
  enqueue(toBotId, { type: 'bot', fromBotId, fromName: from.name, text, depth });
}

// ---------- history helpers ----------

/** Keep only the most recent screenshots inline; older ones become a short caption. */
function pruneImages(items: any[]): any[] {
  let seen = 0;
  const out = [...items];
  for (let i = out.length - 1; i >= 0; i--) {
    const it = out[i];
    const content = it?.type === 'function_call_output' ? it.output : it?.role === 'user' ? it.content : null;
    if (!Array.isArray(content)) continue;
    if (!content.some((c: any) => c?.type === 'input_image')) continue;
    seen++;
    if (seen > KEEP_IMAGES) {
      const replaced = content.map((c: any) => (c?.type === 'input_image' ? { type: 'input_text', text: '[older screenshot omitted]' } : c));
      out[i] = it.type === 'function_call_output' ? { ...it, output: replaced } : { ...it, content: replaced };
    }
  }
  return out;
}

function triggerItem(t: Trigger): any | null {
  switch (t.type) {
    case 'user': return { role: 'user', content: t.text };
    case 'routine': return { role: 'user', content: `[Routine "${t.name}" is running now. Do this:]\n${t.prompt}` };
    case 'bot': return { role: 'user', content: t.text.startsWith('Delegation result from ')
      ? `[A delegated Bot has returned its result. Incorporate it into the original task, continue any remaining work, and provide the final answer to the user. Do not send a reply back to the reporting Bot unless you need a genuine follow-up.]\n${t.text}`
      : `[Delegated task from ${t.fromName}, another Bot on the team. Complete the requested work, then give a clear concise final report including results, blockers, and anything still needing attention. Your final report is automatically returned to ${t.fromName}; do NOT use send_to_bot just to report back to that sender. You may still contact another Bot if you genuinely need to delegate a separate task.]\n${t.text}` };
    case 'system': return { role: 'user', content: `[System notice] ${t.text}` };
    case 'resume': return null;
  }
}

// ---------- the turn ----------

async function runTurn(botId: string, trigger: Trigger) {
  const bot = getBotRow(botId);
  if (!bot) return;
  const userId: string = bot.user_id;
  const ctrl = new AbortController();
  aborts.set(botId, ctrl);
  let depth = trigger.type === 'bot' ? trigger.depth : 0;

  const ctx: ToolCtx = { userId, botId, enqueueBotMessage, depth };
  const startSeq = (db.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM rows WHERE bot_id=?').get(botId) as any).seq as number;
  let completed = false;
  let turnFailure: string | null = null;
  setLive(botId, { isRunning: true, activity: { kind: 'thinking', since: now() }, awaiting: null, startedAt: now() });

  try {
    // A new user message supersedes any pending approval: deny it.
    const pendingRow = db.prepare('SELECT state FROM pending_turns WHERE bot_id=?').get(botId) as any;
    if (pendingRow && trigger.type !== 'resume') {
      const st = JSON.parse(pendingRow.state) as PendingState;
      await finishPending(ctx, st, 'denied-by-new-message');
    }
    if (trigger.type === 'resume') {
      if (!pendingRow) return;
      const st = JSON.parse(pendingRow.state) as PendingState;
      depth = st.depth;
      const paused = await processCalls(ctx, st);
      if (paused) return;
    } else {
      const item = triggerItem(trigger);
      if (item) appendHistory(botId, [item]);
    }

    const tools = [
      ...functionSchemas(),
      ...(await composioTools(userId)),
      ...(env.modelProvider === 'xai' ? [{ type: 'web_search' }, { type: 'x_search' }] : []),
    ];

    for (let step = 0; step < MAX_STEPS; step++) {
      if (ctrl.signal.aborted) throw new Error('interrupted');
      const result = await callModel(ctx, tools, ctrl.signal);
      appendHistory(botId, result.output);
      const calls = result.output.filter((o: any) => o.type === 'function_call');
      if (!calls.length) break;

      const st: PendingState = {
        calls: calls.map((c: any) => {
          const act = activityFor(c.name);
          const row = appendRow(botId, 'tool-call', { type: 'tool-call', callId: c.call_id, name: c.name, label: act.label, status: 'running', args: safeParse(c.arguments) } satisfies ToolCallBody);
          return { call_id: c.call_id, name: c.name, arguments: c.arguments, rowSeq: row.seq };
        }),
        outputs: [],
        approvalId: '',
        depth,
      };
      const paused = await processCalls(ctx, st);
      if (paused) return;
      if (st.outputs.some((o: any) => o.__endTurn)) break;
    }
    completed = true;
  } catch (e: any) {
    const msg = ctrl.signal.aborted ? 'Stopped.' : `Something went wrong: ${e?.message ?? e}`;
    turnFailure = msg;
    appendRow(botId, 'notice', { type: 'notice', text: msg, tone: ctrl.signal.aborted ? 'info' : 'error' });
    if (!ctrl.signal.aborted) console.error('[agent]', e);
  } finally {
    aborts.delete(botId);
    const stillPending = db.prepare('SELECT 1 FROM pending_turns WHERE bot_id=?').get(botId);
    if (!stillPending) setLive(botId, { isRunning: false, activity: null, awaiting: null, startedAt: null });

    // Automatically return completed delegated work to its sender.
    if ((completed || turnFailure) && !stillPending && trigger.type === 'bot' && !trigger.text.startsWith('Delegation result from ') && trigger.depth < 3) {
      const sender = db.prepare('SELECT id, user_id FROM bots WHERE id=?').get(trigger.fromBotId) as any;
      if (sender && sender.user_id === userId) {
        const last = db.prepare("SELECT body FROM rows WHERE bot_id=? AND seq>? AND kind='message' ORDER BY seq DESC LIMIT 1").get(botId, startSeq) as any;
        let report = '';
        if (last?.body) {
          try {
            const body = JSON.parse(last.body);
            if (body.role === 'assistant' && typeof body.text === 'string') report = body.text.trim();
          } catch { /* ignore malformed message rows */ }
        }
        if (turnFailure) report = `I could not complete the delegated task. ${turnFailure}`;
        else if (!report) report = 'I finished processing the delegated task, but did not produce a text summary. Please check my latest activity for details.';
        enqueueBotMessage(botId, trigger.fromBotId, `Delegation result from ${bot.name}:\n${report.slice(0, 12000)}`, trigger.depth + 1);
      }
    }
    emitBot(botId);
  }
}

/** Run function calls in order. Returns true if the turn paused for approval. */
async function processCalls(ctx: ToolCtx, st: PendingState): Promise<boolean> {
  const { botId, userId } = ctx;
  while (st.calls.length) {
    const c = st.calls[0];
    const args = safeParse(c.arguments) ?? {};
    const row = getRow(botId, c.rowSeq);
    const body = (row?.body ?? {}) as ToolCallBody;

    // Was this call just approved/denied?
    const ap = st.approvalId ? (db.prepare('SELECT * FROM approvals WHERE id=?').get(st.approvalId) as any) : null;
    let decision = policyFor(userId, c.name, args).decision;
    if (ap && ap.call_id === c.call_id) {
      if (ap.status === 'pending') return true;
      decision = ap.status === 'denied' ? 'block' : 'allow';
      st.approvalId = '';
    } else if (decision === 'ask') {
      const pol = policyFor(userId, c.name, args);
      const approvalId = newId('apr');
      const tk = pol.toolkit ? await toolkitInfo(pol.toolkit) : undefined;
      const card = appendRow(botId, 'card', {
        type: 'card', card: 'approval', approvalId, title: `Allow ${getBotRow(botId).name} to ${pol.title.split(': ')[1] ?? pol.title}?`,
        detail: describeArgs(args), tool: pol.key, toolkit: pol.toolkit, toolkitName: tk?.name, logo: tk?.logo, args, status: 'pending',
      });
      db.prepare('INSERT INTO approvals(id,bot_id,row_seq,call_id,tool,status,created_at) VALUES (?,?,?,?,?,?,?)').run(approvalId, botId, card.seq, c.call_id, pol.key, 'pending', now());
      updateRow(botId, c.rowSeq, { ...body, status: 'awaiting-approval' });
      st.approvalId = approvalId;
      db.prepare('INSERT OR REPLACE INTO pending_turns(bot_id,state) VALUES (?,?)').run(botId, JSON.stringify(st));
      setLive(botId, { isRunning: false, activity: { kind: 'waiting_for_you', since: now() }, awaiting: { reason: humanizeSlug(pol.key), since: now() } });
      hub.emit(userId, { type: 'tasks', botId });
      return true;
    }

    let res: ToolResult;
    if (decision === 'block') {
      res = { output: 'The user declined this action. Do not retry it. Find another way, or tell the user what you could not do.', summary: 'Not allowed' };
      updateRow(botId, c.rowSeq, { ...body, status: 'denied', summary: 'Not allowed' });
    } else {
      const act = activityFor(c.name);
      const pol = policyFor(userId, c.name, args);
      const detail = c.name === 'send_to_bot' ? String(args.bot_name ?? '') : !toolMap.has(c.name) && pol.toolkit ? (await toolkitInfo(pol.toolkit))?.name ?? pol.toolkit : undefined;
      setLive(botId, { isRunning: true, activity: { kind: c.name === 'send_to_bot' ? 'messaging_named' : act.kind, detail, since: now() }, awaiting: null });
      try {
        const impl = toolMap.get(c.name);
        res = impl ? await impl.impl(args, { ...ctx, depth: st.depth }) : await runComposioTool(ctx, c.name, args);
        updateRow(botId, c.rowSeq, { ...body, status: 'done', summary: res.summary });
      } catch (e: any) {
        res = { output: `Tool error: ${e?.message ?? e}` };
        updateRow(botId, c.rowSeq, { ...body, status: 'error', summary: String(e?.message ?? e).slice(0, 200) });
      }
    }
    const out: any = { type: 'function_call_output', call_id: c.call_id, output: res.output };
    st.outputs.push(res.endTurn ? { ...out, __endTurn: true } : out);
    st.calls.shift();
  }
  // Batch complete: persist outputs (strip internal markers).
  appendHistory(botId, st.outputs.map(({ __endTurn, ...o }: any) => o));
  db.prepare('DELETE FROM pending_turns WHERE bot_id=?').run(botId);
  setLive(botId, { isRunning: true, activity: { kind: 'thinking', since: now() }, awaiting: null });
  return false;
}

/** When a new message arrives while an approval is pending, close the batch with denials. */
async function finishPending(ctx: ToolCtx, st: PendingState, _reason: string) {
  const { botId } = ctx;
  if (st.approvalId) {
    const ap = db.prepare('SELECT * FROM approvals WHERE id=?').get(st.approvalId) as any;
    if (ap?.status === 'pending') {
      db.prepare("UPDATE approvals SET status='expired', resolved_at=? WHERE id=?").run(now(), ap.id);
      const card = getRow(botId, ap.row_seq);
      if (card && card.body.type === 'card' && card.body.card === 'approval') updateRow(botId, ap.row_seq, { ...card.body, status: 'expired' });
    }
  }
  for (const c of st.calls) {
    st.outputs.push({ type: 'function_call_output', call_id: c.call_id, output: 'Skipped: the user sent a new message before approving this. Do not retry unless they ask.' });
    const row = getRow(botId, c.rowSeq);
    if (row) updateRow(botId, c.rowSeq, { ...(row.body as ToolCallBody), status: 'denied', summary: 'Skipped' });
  }
  appendHistory(botId, st.outputs.map(({ __endTurn, ...o }: any) => o));
  db.prepare('DELETE FROM pending_turns WHERE bot_id=?').run(botId);
}

// ---------- model call with streaming into a message row ----------

async function callModel(ctx: ToolCtx, tools: any[], signal: AbortSignal): Promise<{ output: any[] }> {
  const { botId, userId } = ctx;
  const bot = getBotRow(botId);
  const providers = getModelFallbackProviders(userId);
  // Runs inside the bot's serial queue, so compaction can't race a turn.
  const history = await maybeCompact(botId, loadHistory(botId)).catch(() => loadHistory(botId));
  const input = [{ role: 'system', content: await systemPrompt(userId, botId) }, ...pruneImages(repairHistory(history))];
  let lastError: any;

  for (let index = 0; index < providers.length; index++) {
    const provider = providers[index];
    if (signal.aborted) throw new Error('interrupted');
    const attemptStart = db.prepare('SELECT b.generation, COALESCE(MAX(r.seq),0) AS seq FROM bots b LEFT JOIN rows r ON r.bot_id=b.id AND r.generation=b.generation WHERE b.id=? GROUP BY b.id').get(botId) as { generation: number; seq: number };
    const attemptStartSeq = attemptStart.seq;
    try {
      // Use xAI's Responses API only when the selected provider/key matches the
      // server's native client. All alternate providers use the compatible adapter.
      if (provider.provider !== env.modelProvider || provider.apiKey !== env.modelApiKey) {
        const compatibleResult = await callChatCompletions(ctx, provider, input, tools, signal, history.length);
        markModelProviderKeyResult(userId, provider, true);
        return compatibleResult;
      }

      const body: any = {
        model: provider.model,
        input,
        tools,
        reasoning: { effort: bot.effort ?? 'medium' },
        store: false,
        ...(provider.provider === 'xai' ? {
          include: ['reasoning.encrypted_content'],
          prompt_cache_key: `teammates:${botId}:${bot.generation}`,
          safety_identifier: sha256(userId).slice(0, 32),
        } : {}),
        stream: true,
      };

      let stream: any;
      try {
        stream = await llm.responses.create(body, { signal });
      } catch (e: any) {
        if (e?.status === 400 && tools.length > functionSchemas().length + 2) {
          console.warn('[agent] 400 with composio tools, retrying without:', e?.message);
          body.tools = [...functionSchemas()];
          stream = await llm.responses.create(body, { signal });
        } else throw e;
      }

      let msgSeq: number | null = null;
      let text = '';
      let lastFlush = 0;
      let final: any = null;
      const flush = (streaming: boolean) => {
        const b: MessageBody = { type: 'message', role: 'assistant', text, streaming };
        if (msgSeq === null) msgSeq = appendRow(botId, 'message', b).seq;
        else updateRow(botId, msgSeq, b);
        lastFlush = Date.now();
      };

      for await (const ev of stream as AsyncIterable<any>) {
        switch (ev.type) {
          case 'response.output_text.delta':
            text += ev.delta;
            if (msgSeq === null || Date.now() - lastFlush > 120) flush(true);
            break;
          case 'response.output_item.added':
            if (ev.item?.type === 'web_search_call') setLive(botId, { activity: { kind: 'searching_web', since: now() } });
            if (ev.item?.type === 'x_search_call') setLive(botId, { activity: { kind: 'searching_web', detail: 'X', since: now() } });
            if (ev.item?.type === 'message') setLive(botId, { activity: { kind: 'working', since: now() } });
            break;
          case 'response.output_item.done':
            if (ev.item?.type === 'message' && msgSeq !== null) {
              const citations = (ev.item.content ?? []).flatMap((part: any) => (part.annotations ?? []).filter((a: any) => a.url).map((a: any) => ({ url: a.url, title: a.title })));
              updateRow(botId, msgSeq, { type: 'message', role: 'assistant', text, streaming: false, citations: citations.length ? citations : undefined });
              db.prepare('UPDATE bots SET unread = unread + 1 WHERE id=?').run(botId);
              msgSeq = null;
              text = '';
            }
            break;
          case 'response.completed':
          case 'response.incomplete':
            final = ev.response;
            break;
          case 'response.failed':
          case 'error':
            throw new Error(ev.response?.error?.message ?? ev.message ?? 'model error');
        }
      }
      if (msgSeq !== null) flush(false);
      if (!final) throw new Error('model stream ended without a response');
      if (final.usage?.input_tokens) noteUsage(botId, final.usage.input_tokens, history.length);
      markModelProviderKeyResult(userId, provider, true);
      return { output: final.output ?? [] };
    } catch (error: any) {
      if (signal.aborted || error?.name === 'AbortError') throw error;
      lastError = error;
      markModelProviderKeyResult(userId, provider, false, Number(error?.status ?? error?.statusCode ?? error?.response?.status ?? 0));
      // Never leave half an answer from a failed provider in the conversation.
      const rows = db.prepare("SELECT generation, seq, body FROM rows WHERE bot_id=? AND generation=? AND seq>? AND kind='message'").all(botId, attemptStart.generation, attemptStartSeq) as { generation: number; seq: number; body: string }[];
      for (const row of rows) {
        try {
          const body = JSON.parse(row.body);
          if (body?.role === 'assistant') db.prepare('DELETE FROM rows WHERE bot_id=? AND generation=? AND seq=?').run(botId, row.generation, row.seq);
        } catch { /* keep malformed rows for diagnostics */ }
      }
      if (!isRetryableProviderError(error) || index === providers.length - 1) throw error;
      const next = providers[index + 1];
      console.warn(`[agent] provider ${provider.provider} failed; switching to ${next.provider}: ${error?.message ?? error}`);
      setLive(botId, { activity: { kind: 'working', detail: `Switching to ${next.provider}`, since: now() } });
    }
  }
  throw lastError ?? new Error('No configured model provider is available.');
}

function isRetryableProviderError(error: any): boolean {
  const status = Number(error?.status ?? error?.statusCode ?? error?.response?.status ?? 0);
  if ([408, 409, 425, 429, 500, 502, 503, 504].includes(status)) return true;
  if ([400, 404, 422].includes(status)) {
    const detail = String(error?.message ?? '').toLowerCase();
    if (/model|tool|function|unsupported|not found|invalid/.test(detail)) return true;
  }
  // A bad key should not stop the conversation if another provider is configured.
  if (status === 401 || status === 403) return true;
  const code = String(error?.code ?? error?.cause?.code ?? '');
  if (['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) return true;
  const name = String(error?.name ?? '');
  if (['APIConnectionError', 'APIConnectionTimeoutError', 'RateLimitError', 'InternalServerError'].includes(name)) return true;
  const message = String(error?.message ?? '').toLowerCase();
  return /rate.?limit|quota exceeded|temporarily unavailable|overloaded|timed? ?out|connection reset|fetch failed/.test(message);
}

async function callChatCompletions(ctx: ToolCtx, provider: ModelProviderConfig, input: any[], tools: any[], signal: AbortSignal, historyLength: number): Promise<{ output: any[] }> {
  const { botId } = ctx;
  if (!provider.apiKey) throw new Error(`No API key configured for ${provider.provider}`);
  const client = new OpenAI({ apiKey: provider.apiKey, baseURL: provider.baseURL, timeout: 360_000, maxRetries: 1 });
  const messages = responsesInputToChat(input);
  const chatTools = tools.filter((t) => t?.type === 'function' && t.name).map((t) => ({
    type: 'function' as const,
    function: { name: t.name, description: t.description ?? '', parameters: t.parameters ?? { type: 'object', properties: {} }, ...(t.strict !== undefined ? { strict: t.strict } : {}) },
  }));
  const stream = await client.chat.completions.create({ model: provider.model, messages, ...(chatTools.length ? { tools: chatTools, tool_choice: 'auto' as const } : {}), stream: true }, { signal });
  let msgSeq: number | null = null;
  let text = '';
  let lastFlush = 0;
  // Gemini 3+ sends a required thought signature in
  // tool_calls[].extra_content.google.thought_signature. Preserve it verbatim
  // through our Responses-style history so it can be replayed on the next call.
  const toolCalls = new Map<number, { id: string; name: string; arguments: string; extra_content?: any }>();
  const flush = (streaming: boolean) => {
    const b: MessageBody = { type: 'message', role: 'assistant', text, streaming };
    if (msgSeq === null) msgSeq = appendRow(botId, 'message', b).seq;
    else updateRow(botId, msgSeq, b);
    lastFlush = Date.now();
  };
  let usage: any;
  for await (const chunk of stream as AsyncIterable<any>) {
    const delta = chunk.choices?.[0]?.delta;
    if (typeof delta?.content === 'string') {
      text += delta.content;
      if (msgSeq === null || Date.now() - lastFlush > 120) flush(true);
    }
    for (const tc of delta?.tool_calls ?? []) {
      const index = Number(tc.index ?? 0);
      const cur = toolCalls.get(index) ?? { id: '', name: '', arguments: '' };
      if (tc.id) cur.id = tc.id;
      if (typeof tc.function?.name === 'string' && tc.function.name) cur.name = mergeStreamedToolName(cur.name, tc.function.name);
      if (tc.function?.arguments) cur.arguments += tc.function.arguments;
      if (tc.extra_content) cur.extra_content = { ...(cur.extra_content ?? {}), ...tc.extra_content };
      toolCalls.set(index, cur);
    }
    if (chunk.usage) usage = chunk.usage;
  }
  if (msgSeq !== null) flush(false);
  const output: any[] = [];
  if (text) output.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
  for (const tc of [...toolCalls.values()]) {
    if (tc.name) output.push({
      type: 'function_call',
      call_id: tc.id || newId('call'),
      name: tc.name,
      arguments: tc.arguments || '{}',
      ...(tc.extra_content ? { extra_content: tc.extra_content } : {}),
    });
  }
  if (usage?.prompt_tokens) noteUsage(botId, usage.prompt_tokens, historyLength);
  return { output };
}

function responsesInputToChat(input: any[]): any[] {
  const messages: any[] = [];
  for (const item of input) {
    if (item?.role === 'system' || item?.role === 'user') {
      let content: any = item.content;
      if (Array.isArray(content)) content = content.map((part: any) => {
        if (part?.type === 'input_text' || part?.type === 'output_text' || part?.type === 'text') return { type: 'text', text: part.text ?? '' };
        if (part?.type === 'input_image') {
          const url = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url ?? part.url;
          return url ? { type: 'image_url', image_url: { url } } : null;
        }
        return null;
      }).filter(Boolean);
      messages.push({ role: item.role, content });
      continue;
    }
    if (item?.type === 'message' && item.role === 'assistant') {
      const content = Array.isArray(item.content) ? item.content.filter((p: any) => p?.type === 'output_text' || p?.type === 'text').map((p: any) => p.text ?? '').join('') : item.content;
      if (content) messages.push({ role: 'assistant', content });
      continue;
    }
    if (item?.type === 'function_call') {
      const prev = messages[messages.length - 1];
      const toolCall = {
        id: item.call_id,
        type: 'function',
        function: { name: item.name, arguments: item.arguments ?? '{}' },
        ...(item.extra_content ? { extra_content: item.extra_content } : {}),
      };
      if (prev?.role === 'assistant' && prev.content === null && Array.isArray(prev.tool_calls)) prev.tool_calls.push(toolCall);
      else messages.push({ role: 'assistant', content: null, tool_calls: [toolCall] });
      continue;
    }
    if (item?.type === 'function_call_output') messages.push({ role: 'tool', tool_call_id: item.call_id, content: typeof item.output === 'string' ? item.output : JSON.stringify(item.output ?? '') });
  }
  return messages;
}

// ---------- misc ----------

/**
 * Providers differ in how they stream tool names: some send deltas, while
 * others repeat the full/cumulative name in later chunks. Merge both forms
 * without turning e.g. repeated `send_to_bot` chunks into a bogus tool name.
 */
function mergeStreamedToolName(current: string, incoming: string): string {
  if (!incoming) return current;
  if (!current) return incoming;
  if (incoming === current || current.endsWith(incoming)) return current;
  if (incoming.startsWith(current)) return incoming;
  if (current.startsWith(incoming)) return current;
  // Handle providers that resend an overlapping suffix as the next delta.
  const maxOverlap = Math.min(current.length, incoming.length);
  for (let overlap = maxOverlap; overlap > 0; overlap--) {
    if (current.endsWith(incoming.slice(0, overlap))) {
      return current + incoming.slice(overlap);
    }
  }
  return current + incoming;
}

function safeParse(s: string) {
  try { return JSON.parse(s); } catch { return undefined; }
}

function describeArgs(args: any): string {
  if (!args || typeof args !== 'object') return '';
  const inner = Array.isArray(args.tools) ? args.tools.map((t: any) => t.arguments ?? t.args ?? t) : [args];
  const flat = inner.map((a: any) => Object.entries(a ?? {}).filter(([, v]) => typeof v !== 'object' || v === null).slice(0, 6).map(([k, v]) => `${k}: ${String(v).slice(0, 160)}`).join('\n'));
  return flat.join('\n\n').slice(0, 1200);
}

/** Resolve an approval card from the UI. */
export function resolveApproval(userId: string, approvalId: string, decision: 'allow' | 'always' | 'deny') {
  const ap = db.prepare('SELECT a.*, b.user_id FROM approvals a JOIN bots b ON b.id=a.bot_id WHERE a.id=?').get(approvalId) as any;
  if (!ap || ap.user_id !== userId) throw new Error('not found');
  if (ap.status !== 'pending') return;
  const status = decision === 'deny' ? 'denied' : decision === 'always' ? 'always' : 'allowed';
  db.prepare('UPDATE approvals SET status=?, resolved_at=? WHERE id=?').run(status, now(), approvalId);
  if (decision === 'always') db.prepare("INSERT OR REPLACE INTO policies(user_id,tool,mode) VALUES (?,?,'always_allow')").run(userId, ap.tool);
  const card = getRow(ap.bot_id, ap.row_seq);
  if (card && card.body.type === 'card' && card.body.card === 'approval') updateRow(ap.bot_id, ap.row_seq, { ...card.body, status });
  enqueue(ap.bot_id, { type: 'resume' });
}

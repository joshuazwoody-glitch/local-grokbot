import { db, now } from './db.js';
import { newId } from './lib/ids.js';
import { appendRow } from './store.js';

let enqueueFn: ((botId: string, turn: any) => void) | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

/**
 * Local one-shot alarms and timers. They are persisted in SQLite and delivered to
 * the owning Bot's conversation. If Windows is asleep/off, delivery happens after
 * the app starts again; this is not a firmware/phone alarm.
 */
export function initAlarms(enqueue: (botId: string, turn: any) => void) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS alarms (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('alarm','timer')),
      due_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','fired','cancelled')),
      created_at INTEGER NOT NULL,
      fired_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS alarms_due ON alarms(status, due_at);
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS alarm_outbox (
      alarm_id TEXT PRIMARY KEY REFERENCES alarms(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      dispatched_at INTEGER
    );
  `);
  enqueueFn = enqueue;
  if (timer) clearInterval(timer);
  timer = setInterval(tick, 1000);
  timer.unref();
  tick();
}

function tick() {
  if (!enqueueFn) return;
  // Persist due alarms and their delivery jobs together. If the process exits after
  // firing an alarm, the outbox is retried on the next tick/start instead of losing it.
  const due = db.prepare("SELECT * FROM alarms WHERE status='pending' AND due_at<=? ORDER BY due_at LIMIT 50").all(now()) as any[];
  const fire = db.transaction((items: any[]) => {
    for (const alarm of items) {
      const changed = db.prepare("UPDATE alarms SET status='fired',fired_at=? WHERE id=? AND status='pending'").run(now(), alarm.id);
      if (!changed.changes) continue;
      db.prepare('INSERT OR IGNORE INTO alarm_outbox(alarm_id,created_at) VALUES (?,?)').run(alarm.id, now());
      const when = new Date(alarm.due_at).toLocaleString();
      const text = alarm.kind === 'timer' ? `Timer finished: ${alarm.label}` : `Alarm: ${alarm.label}`;
      appendRow(alarm.bot_id, 'event', { type: 'event', event: 'alarm-fired', text, ref: alarm.id });
    }
  });
  fire(due);

  const pending = db.prepare(`
    SELECT a.* FROM alarm_outbox o JOIN alarms a ON a.id=o.alarm_id
    WHERE o.dispatched_at IS NULL ORDER BY o.created_at LIMIT 50
  `).all() as any[];
  for (const alarm of pending) {
    const when = new Date(alarm.due_at).toLocaleString();
    const text = alarm.kind === 'timer' ? `Timer finished: ${alarm.label}` : `Alarm: ${alarm.label}`;
    try {
      enqueueFn(alarm.bot_id, {
        type: 'system',
        text: `[Reminder]${text}. It was scheduled for ${when}. Tell the user briefly that it is due. Do not claim an audible alarm sounded.`,
      });
      db.prepare('UPDATE alarm_outbox SET dispatched_at=? WHERE alarm_id=? AND dispatched_at IS NULL').run(now(), alarm.id);
    } catch (error) {
      console.error('[alarms] reminder dispatch failed; will retry', alarm.id, error);
    }
  }
}

export function createTimer(userId: string, botId: string, durationSeconds: number, label: string) {
  if (!Number.isInteger(durationSeconds) || durationSeconds < 1 || durationSeconds > 86400) {
    throw new Error('A timer must be between 1 second and 24 hours.');
  }
  return create(userId, botId, 'timer', now() + durationSeconds * 1000, label);
}

export function createAlarm(userId: string, botId: string, dueAt: string, label: string) {
  // Require an explicit Z or numeric UTC offset; timezone-less dates parse differently
  // across machines and would make alarms fire at surprising local times.
  if (!/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d{1,3})?)?(?:Z|[+-]\\d{2}:?\\d{2})$/i.test(dueAt)) {
    throw new Error('Use an ISO 8601 date and time with Z or an explicit timezone offset.');
  }
  const parsed = Date.parse(dueAt);
  if (!Number.isFinite(parsed)) throw new Error('Use a valid ISO 8601 date and time.');
  const delta = parsed - now();
  if (delta <= 0 || delta > 24 * 60 * 60 * 1000) throw new Error('An alarm must be in the next 24 hours.');
  return create(userId, botId, 'alarm', parsed, label);
}

function create(userId: string, botId: string, kind: 'alarm' | 'timer', dueAt: number, label: string) {
  const bot = db.prepare('SELECT id FROM bots WHERE id=? AND user_id=?').get(botId, userId);
  if (!bot) throw new Error('Bot not found.');
  const id = newId('alm');
  const cleanLabel = String(label || (kind === 'timer' ? 'Timer' : 'Alarm')).trim().slice(0, 180);
  db.prepare('INSERT INTO alarms(id,user_id,bot_id,label,kind,due_at,status,created_at) VALUES (?,?,?,?,?,? ,\'pending\',?)')
    .run(id, userId, botId, cleanLabel, kind, dueAt, now());
  return { id, botId, label: cleanLabel, kind, dueAt, status: 'pending' };
}

export function listAlarms(userId: string, botId: string) {
  return db.prepare("SELECT id,bot_id AS botId,label,kind,due_at AS dueAt,status,created_at AS createdAt,fired_at AS firedAt FROM alarms WHERE user_id=? AND bot_id=? AND status='pending' ORDER BY due_at")
    .all(userId, botId);
}

export function cancelAlarm(userId: string, botId: string, id: string) {
  const result = db.prepare("UPDATE alarms SET status='cancelled' WHERE id=? AND user_id=? AND bot_id=? AND status='pending'").run(id, userId, botId);
  return result.changes > 0;
}

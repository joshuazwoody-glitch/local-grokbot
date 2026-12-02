import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import net from 'node:net';
import { WebSocket } from 'ws';
import { db, now } from './db.js';
import { env } from './env.js';

const exec = promisify(execFile);
const DISTRO = env.localDesktopDistro;
const PORT_BASE = 20000;
const PORT_LIMIT = 40000;
const inflight = new Map<string, Promise<{ port: number; display: number }>>();
const ready = new Map<string, { port: number; display: number }>();

// Port selection includes an async OS-level availability check. Serialize the
// entire check-and-reserve sequence so two Bots waking at the same time cannot
// both choose the same first free 20000-series port.
let portAllocationTail: Promise<void> = Promise.resolve();
async function withPortAllocationLock<T>(job: () => Promise<T>): Promise<T> {
  const previous = portAllocationTail;
  let release!: () => void;
  portAllocationTail = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try { return await job(); }
  finally { release(); }
}

function linuxUser(botId: string) { return `bot_${createHash('sha256').update(botId).digest('hex').slice(0, 12)}`; }
export function localDesktopPassword(botId: string) {
  // VNC's legacy DES authentication uses at most eight password bytes. This secret never reaches the browser.
  return createHash('sha256').update(env.sessionSecret).update('\0').update(botId).digest('hex').slice(0, 8);
}
function quote(value: string) { return `'${value.replace(/'/g, `'\\''`)}'`; }

async function runWsl(args: string[], timeout = 30_000) {
  if (process.platform !== 'win32') throw new Error('Bot-owned Linux desktops currently require Windows with WSL2.');
  try {
    const result = await exec('wsl.exe', args, { timeout, windowsHide: true, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' });
    return result.stdout.trim();
  } catch (e: any) {
    const detail = String(e?.stderr || e?.message || e).replace(/\u0000/g, '').trim().slice(-1200);
    throw new Error(`Could not start the Bot desktop in WSL2 (${DISTRO}). Run INSTALL LOCAL GROKBOT.bat again to install the desktop runtime. ${detail}`);
  }
}

export async function ensureLocalDistro() {
  if (!env.localDesktopEnabled) throw new Error('Bot-owned desktops are disabled. Set LOCAL_DESKTOP_ENABLED=1 and run the Windows installer.');
  await runWsl(['-d', DISTRO, '-u', 'root', '--', 'bash', '-lc', 'command -v tigervncserver >/dev/null && command -v websockify >/dev/null && command -v startxfce4 >/dev/null && command -v chromium >/dev/null'], 30_000);
  return DISTRO;
}

function isPortOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    socket.setTimeout(500);
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => { socket.destroy(); resolve(false); });
    socket.once('timeout', () => { socket.destroy(); resolve(false); });
  });
}

async function allocate(botId: string, userId: string) {
  return withPortAllocationLock(async () => {
    const existing = db.prepare('SELECT ws_port FROM local_desktops WHERE bot_id=? AND user_id=?').get(botId, userId) as { ws_port: number } | undefined;
    if (existing) return existing.ws_port;
    const bot = db.prepare('SELECT user_id FROM bots WHERE id=?').get(botId) as { user_id: string } | undefined;
    if (!bot || bot.user_id !== userId) throw new Error('Bot not found or not owned by this account.');
    const used = new Set((db.prepare('SELECT ws_port FROM local_desktops').all() as { ws_port: number }[]).map((x) => x.ws_port));
    let port = PORT_BASE;
    while ((used.has(port) || await isPortOpen(port)) && port < PORT_LIMIT) port++;
    if (port >= PORT_LIMIT) throw new Error('The local desktop port range is full.');
    // INSERT (not INSERT OR IGNORE) makes an unexpected reservation conflict
    // explicit rather than returning a missing or another Bot's screen record.
    db.prepare('INSERT INTO local_desktops(bot_id,user_id,linux_user,ws_port,created_at,updated_at) VALUES (?,?,?,?,?,?)')
      .run(botId, userId, linuxUser(botId), port, now(), now());
    return port;
  });
}

function probeVnc(port: number, timeoutMs = 5_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/websockify`, ['binary'], { handshakeTimeout: timeoutMs });
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch { /* */ }
      if (error) reject(error); else resolve();
    };
    const timer = setTimeout(() => finish(new Error(`VNC protocol probe timed out on port ${port}`)), timeoutMs);
    ws.once('open', () => {});
    ws.once('error', (error) => finish(new Error(`WebSocket probe failed on port ${port}: ${error.message}`)));
    ws.once('close', (code) => {
      if (!settled) finish(new Error(`WebSocket closed before VNC handshake (code ${code}) on port ${port}`));
    });
    ws.once('message', (data) => {
      const packet = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      const version = packet.subarray(0, 12).toString('ascii');
      if (packet.length < 12 || !/^RFB \d{3}\.\d{3}\n$/.test(version)) {
        finish(new Error(`Port ${port} accepted WebSocket but did not return a valid VNC protocol greeting`));
        return;
      }
      // Complete the first half of the RFB version negotiation to prove the
      // WebSocket proxy is connected to a real VNC server, not just listening.
      try { ws.send(Buffer.from('RFB 003.008\n')); } catch { /* closing below */ }
      finish();
    });
  });
}

function waitForPort(port: number, timeoutMs = 20_000): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.createConnection({ host: '127.0.0.1', port });
      socket.setTimeout(800);
      const retry = () => {
        if (Date.now() - started > timeoutMs) reject(new Error(`The Bot desktop did not open its local screen port ${port}.`));
        else setTimeout(attempt, 500);
      };
      socket.once('connect', () => { socket.destroy(); resolve(); });
      socket.once('error', () => { socket.destroy(); retry(); });
      socket.once('timeout', () => { socket.destroy(); retry(); });
    };
    attempt();
  });
}

export async function ensureLocalDesktop(userId: string, botId: string): Promise<{ port: number; display: number }> {
  const existing = inflight.get(botId);
  if (existing) return existing;
  const pending = (async () => {
    await ensureLocalDistro();
    let port = await allocate(botId, userId);
    let display = port - PORT_BASE + 10;
    if (await isPortOpen(port)) {
      try {
        await probeVnc(port);
        const result = { port, display };
        ready.set(botId, result);
        return result;
      } catch {
        ready.delete(botId);
        // First stop our own managed services. If the port remains occupied,
        // another Windows/WSL process owns it; lease a different port instead
        // of repeatedly trying to bind the same default 20000.
        await resetLocalDesktop(botId);
        if (await isPortOpen(port)) {
          const replacement = await withPortAllocationLock(async () => {
            const used = new Set((db.prepare('SELECT ws_port FROM local_desktops WHERE bot_id<>?').all(botId) as { ws_port: number }[]).map((x) => x.ws_port));
            let candidate = PORT_BASE;
            while ((used.has(candidate) || await isPortOpen(candidate)) && candidate < PORT_LIMIT) candidate++;
            if (candidate >= PORT_LIMIT) throw new Error('No free local desktop ports remain after detecting a port conflict.');
            db.prepare('UPDATE local_desktops SET ws_port=?, updated_at=? WHERE bot_id=? AND user_id=?').run(candidate, now(), botId, userId);
            return candidate;
          });
          port = replacement;
          display = port - PORT_BASE + 10;
          console.warn(`[local-desktop] port conflict bot=${botId}; reassigned screen relay to ${port}`);
        }
      }
    }
    const user = linuxUser(botId);
    const password = localDesktopPassword(botId);
    const home = `/home/${user}`;
    const xstartup = Buffer.from('#!/bin/sh\nunset SESSION_MANAGER\nunset DBUS_SESSION_BUS_ADDRESS\nexec dbus-launch --exit-with-session startxfce4\n').toString('base64');
    const rootScript = [
      `id -u ${quote(user)} >/dev/null 2>&1 || useradd --create-home --shell /bin/bash ${quote(user)}`,
      `chmod 700 ${quote(home)} && install -d -m 700 -o ${quote(user)} -g ${quote(user)} ${quote(home + '/.vnc')}`,
    ].join(' && ');
    await runWsl(['-d', DISTRO, '-u', 'root', '--', 'bash', '-lc', rootScript]);
    const userScript = [
      'mkdir -p "$HOME/.vnc" "$HOME/Desktop" "$HOME/Documents" "$HOME/Downloads" "$HOME/.chromium-profile" "$HOME/.cache" "$HOME/.local/share/local-grokbot"',
      `printf '%s' ${quote(xstartup)} | base64 -d > "$HOME/.vnc/xstartup"`,
      'chmod 700 "$HOME/.vnc/xstartup"',
      `printf '%s\\n' ${quote(password)} | tigervncpasswd -f > "$HOME/.vnc/passwd"`,
      'chmod 600 "$HOME/.vnc/passwd"',
      `if ! ss -ltn 2>/dev/null | grep -q ':${5900 + display} '; then rm -f /tmp/.X${display}-lock /tmp/.X11-unix/X${display}; tigervncserver :${display} -localhost yes -geometry 1440x900 -depth 24 -SecurityTypes VncAuth -rfbauth "$HOME/.vnc/passwd" -xstartup "$HOME/.vnc/xstartup"; fi`,
      `sleep 2; if ! ss -ltn 2>/dev/null | grep -q ':${port} '; then nohup websockify --heartbeat=30 127.0.0.1:${port} 127.0.0.1:${5900 + display} > "$HOME/.local-grokbot-websockify.log" 2>&1 < /dev/null & echo $! > "$HOME/.local-grokbot-websockify.pid"; fi`,
    ].join(' && ');
    const startDesktop = async () => {
      await runWsl(['-d', DISTRO, '-u', user, '--', 'bash', '-lc', userScript], 45_000);
      await waitForPort(port);
      await probeVnc(port);
    };
    try {
      await startDesktop();
    } catch (firstError: any) {
      // A listening TCP port is not enough: it may belong to a stale websockify
      // process or an unrelated service. Tear down this Bot's managed session and
      // make one clean restart before returning a failure.
      console.warn(`[local-desktop] screen health check failed bot=${botId} port=${port}; restarting managed desktop: ${firstError?.message ?? firstError}`);
      await resetLocalDesktop(botId);
      await new Promise((resolve) => setTimeout(resolve, 500));
      try {
        await startDesktop();
      } catch (secondError: any) {
        let diagnostics = '';
        try {
          diagnostics = await runWsl(['-d', DISTRO, '-u', user, '--', 'bash', '-lc',
            `echo '--- listeners ---'; ss -ltnp 2>&1 | grep -E ':(${port}|${5900 + display})\\b' || true; echo '--- websockify log ---'; tail -n 40 ${quote(home + '/.local-grokbot-websockify.log')} 2>&1 || true; echo '--- VNC log ---'; for f in "$HOME"/.vnc/*:${display}.log; do [ -f "$f" ] && tail -n 40 "$f"; done`,
          ], 15_000);
        } catch (diagnosticError: any) { diagnostics = String(diagnosticError?.message ?? diagnosticError); }
        throw new Error(`Bot desktop failed its VNC/WebSocket health check after an automatic restart. First attempt: ${firstError?.message ?? firstError}. Restart attempt: ${secondError?.message ?? secondError}. Diagnostics: ${diagnostics.slice(-5000)}`);
      }
    }
    db.prepare('UPDATE local_desktops SET updated_at=? WHERE bot_id=?').run(now(), botId);
    const result = { port, display };
    ready.set(botId, result);
    return result;
  })();
  inflight.set(botId, pending);
  try { return await pending; }
  finally { if (inflight.get(botId) === pending) inflight.delete(botId); }
}

async function asBot(botId: string, command: string, timeout = 30_000) {
  const row = db.prepare('SELECT linux_user, ws_port FROM local_desktops WHERE bot_id=?').get(botId) as { linux_user: string; ws_port: number } | undefined;
  if (!row) throw new Error('This Bot does not have a desktop yet.');
  const display = row.ws_port - PORT_BASE + 10;
  return runWsl(['-d', DISTRO, '-u', row.linux_user, '--', 'bash', '-lc', `export DISPLAY=:${display}; ${command}`], timeout);
}

export async function localDesktopScreenshot(botId: string) {
  const file = `/home/${linuxUser(botId)}/.cache/local-grokbot-screen.jpg`;
  const base64 = await asBot(botId, `scrot -q 78 -o ${quote(file)} && base64 -w0 ${quote(file)}`, 20_000);
  return { base64, width: 1440, height: 900 };
}

export async function localDesktopClick(botId: string, x: number, y: number, button: 'left' | 'right' | 'middle' = 'left', double = false) {
  const px = Math.max(0, Math.min(1439, Math.trunc(x)));
  const py = Math.max(0, Math.min(899, Math.trunc(y)));
  const btn = button === 'right' ? 3 : button === 'middle' ? 2 : 1;
  await asBot(botId, `xdotool mousemove --sync ${px} ${py} click ${double ? '--repeat 2 --delay 100 ' : ''}${btn}`);
}

export async function localDesktopType(botId: string, text: string) {
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += 1200) chunks.push(text.slice(i, i + 1200));
  for (const chunk of chunks) {
    const encoded = Buffer.from(chunk, 'utf8').toString('base64');
    await asBot(botId, `xdotool type --clearmodifiers --delay 1 -- "$(printf '%s' ${quote(encoded)} | base64 -d)"`, 30_000);
  }
}

export async function localDesktopKey(botId: string, keys: string) {
  if (!/^[a-zA-Z0-9_+.-]{1,80}$/.test(keys)) throw new Error('Unsupported key name.');
  await asBot(botId, `xdotool key --clearmodifiers ${quote(keys)}`);
}

export async function localDesktopScroll(botId: string, x: number, y: number, direction: 'up' | 'down', amount = 3) {
  const px = Math.max(0, Math.min(1439, Math.trunc(x)));
  const py = Math.max(0, Math.min(899, Math.trunc(y)));
  const count = Math.max(1, Math.min(20, Math.trunc(amount)));
  await asBot(botId, `xdotool mousemove --sync ${px} ${py} click --repeat ${count} --delay 80 ${direction === 'up' ? 4 : 5}`);
}

export async function localDesktopDrag(botId: string, startX: number, startY: number, endX: number, endY: number) {
  const sx = Math.max(0, Math.min(1439, Math.trunc(startX)));
  const sy = Math.max(0, Math.min(899, Math.trunc(startY)));
  const ex = Math.max(0, Math.min(1439, Math.trunc(endX)));
  const ey = Math.max(0, Math.min(899, Math.trunc(endY)));
  await asBot(botId, `xdotool mousemove --sync ${sx} ${sy} mousedown 1 mousemove --sync --duration 0.5 ${ex} ${ey} mouseup 1`);
}

export async function localDesktopShell(botId: string, command: string, timeoutSeconds = 120) {
  if (!command.trim()) throw new Error('Command cannot be empty.');
  const timeout = Math.max(1, Math.min(290, Math.trunc(timeoutSeconds)));
  const wrapped = `set +e; ( ${command} ) 2>&1; __lg_status=$?; printf '\\n__LOCAL_GROKBOT_EXIT__=%s\\n' "$__lg_status"; exit 0`;
  const output = await asBot(botId, wrapped, (timeout + 5) * 1000);
  const match = output.match(/\n__LOCAL_GROKBOT_EXIT__=(\d+)\s*$/);
  return { exit_code: match ? Number(match[1]) : 0, output: (match ? output.slice(0, match.index) : output).slice(-20_000) };
}

export async function localDesktopInternetCheck(botId: string) {
  // Run both checks as the Bot's own Linux user, not from the Windows host.
  // This distinguishes WSL DNS failures from outbound HTTPS/TLS failures.
  const command = [
    "printf '%s\\n' '--- DNS ---'",
    "if getent ahosts example.com > /tmp/local-grokbot-dns-check.txt 2>/dev/null && [ -s /tmp/local-grokbot-dns-check.txt ]; then head -n 2 /tmp/local-grokbot-dns-check.txt; else echo DNS_FAILED; fi",
    "printf '%s\\n' '--- HTTPS ---'",
    "curl -sSIL --max-time 12 https://example.com -o /dev/null -w 'HTTPS_STATUS=%{http_code}\\n' 2>&1 || echo HTTPS_FAILED",
  ].join('; ');
  const output = await asBot(botId, command, 20_000);
  const dnsOk = !output.includes('DNS_FAILED') && /(?:^|\n)[0-9a-f:.]+\s+STREAM\s+/.test(output);
  const httpsStatus = Number(output.match(/HTTPS_STATUS=(\d{3})/)?.[1] ?? 0);
  const httpsOk = httpsStatus >= 200 && httpsStatus < 400;
  return {
    ok: dnsOk && httpsOk,
    dns: dnsOk ? 'ok' : 'failed',
    https: httpsOk ? 'ok' : 'failed',
    httpsStatus: httpsStatus || null,
    output: output.slice(-4000),
    hint: !dnsOk ? 'WSL DNS resolution failed. Check WSL networking, VPN/firewall rules, and DNS tunneling.' :
      !httpsOk ? 'DNS works but outbound HTTPS failed. Check Windows firewall, VPN/proxy settings, and WSL outbound access.' : 'The Bot PC can resolve DNS and reach HTTPS websites.',
  };
}

export async function localDesktopOpenBrowser(botId: string, address: string) {
  const url = new URL(address);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only HTTP and HTTPS pages can be opened on the Bot desktop.');
  const encoded = Buffer.from(url.toString(), 'utf8').toString('base64');
  await asBot(botId, `mkdir -p "$HOME/.chromium-profile"; nohup chromium --no-sandbox --user-data-dir="$HOME/.chromium-profile" --no-first-run --new-window "$(printf '%s' ${quote(encoded)} | base64 -d)" >"$HOME/.local/share/local-grokbot/chromium.log" 2>&1 < /dev/null &`, 20_000);
}

export async function localDesktopWriteFile(botId: string, filename: string, content: string) {
  if (!/^[a-zA-Z0-9._-]{1,120}$/.test(filename) || filename === '.' || filename === '..') throw new Error('Invalid file name.');
  const encoded = Buffer.from(content, 'utf8').toString('base64');
  await asBot(botId, `mkdir -p "$HOME/Documents"; printf '%s' ${quote(encoded)} | base64 -d > "$HOME/Documents/${filename}"`, 20_000);
  return `/home/${linuxUser(botId)}/Documents/${filename}`;
}

export async function resetLocalDesktop(botId: string) {
  ready.delete(botId);
  const row = db.prepare('SELECT linux_user, ws_port FROM local_desktops WHERE bot_id=?').get(botId) as { linux_user: string; ws_port: number } | undefined;
  if (!row) return;
  const display = row.ws_port - PORT_BASE + 10;
  const command = [
    'if [ -f "$HOME/.local-grokbot-websockify.pid" ]; then p="$(cat "$HOME/.local-grokbot-websockify.pid" 2>/dev/null || true)"; if [ -n "$p" ] && kill -0 "$p" 2>/dev/null && tr "\\0" " " < "/proc/$p/cmdline" | grep -q "[w]ebsockify"; then kill "$p" 2>/dev/null || true; fi; rm -f "$HOME/.local-grokbot-websockify.pid"; fi',
    'pkill -u "$(id -u)" -x chromium 2>/dev/null || true',
    `tigervncserver -kill :${display} >/dev/null 2>&1 || true`,
  ].join('; ');
  await runWsl(['-d', DISTRO, '-u', row.linux_user, '--', 'bash', '-lc', command], 20_000);
}

export async function stopLocalDistro() {
  ready.clear();
  if (process.platform !== 'win32' || !env.localDesktopEnabled) return;
  try { await exec('wsl.exe', ['--terminate', DISTRO], { timeout: 15_000, windowsHide: true }); }
  catch (e: any) { if (e?.code !== 0) throw new Error(`Could not suspend the local Bot desktops: ${e?.message ?? e}`); }
}

import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import WebSocket from 'ws';

interface BrowserSession {
  child: ChildProcess | null;
  port: number;
  profile: string;
  websocketUrl: string;
  targetId: string;
}

interface CdpReply {
  id?: number;
  result?: any;
  error?: { message?: string; code?: number };
  method?: string;
  params?: any;
}

const sessions = new Map<string, Promise<BrowserSession>>();

function safeId(value: string) {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 100);
}

function profilePath(botId: string) {
  const root = process.env.LOCALAPPDATA || process.env.USERPROFILE || process.cwd();
  return path.join(root, 'LocalGrokbot', 'browser-profiles', safeId(botId));
}

async function chromeExecutable(): Promise<string> {
  const candidates = [
    process.env.LOCAL_GROKBOT_CHROME,
    process.env.PROGRAMFILES ? path.join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe') : undefined,
    process.env['PROGRAMFILES(X86)'] ? path.join(process.env['PROGRAMFILES(X86)']!, 'Google', 'Chrome', 'Application', 'chrome.exe') : undefined,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe') : undefined,
    process.env.PROGRAMFILES ? path.join(process.env.PROGRAMFILES, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : undefined,
    process.env['PROGRAMFILES(X86)'] ? path.join(process.env['PROGRAMFILES(X86)']!, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : undefined,
  ].filter((x): x is string => !!x);
  for (const candidate of candidates) {
    try { await fs.access(candidate); return candidate; } catch { /* try next */ }
  }
  if (process.platform !== 'win32') {
    for (const candidate of ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge']) {
      const { execFileSync } = await import('node:child_process');
      try { return execFileSync('which', [candidate], { encoding: 'utf8' }).trim(); } catch { /* try next */ }
    }
  }
  throw new Error('Google Chrome is not installed. Run INSTALL LOCAL GROKBOT.bat again, or install Chrome.');
}

async function endpoint(port: number) {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) });
  if (!response.ok) throw new Error(`Chrome DevTools returned HTTP ${response.status}`);
  const targets = await response.json() as any[];
  const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!page) throw new Error('Chrome started but no controllable page is available.');
  return page as { id: string; webSocketDebuggerUrl: string };
}

async function launch(botId: string): Promise<BrowserSession> {
  const profile = profilePath(botId);
  await fs.mkdir(profile, { recursive: true });
  const activePortFile = path.join(profile, 'DevToolsActivePort');

  // Reuse a browser left running after a server restart.
  try {
    const lines = (await fs.readFile(activePortFile, 'utf8')).trim().split(/\r?\n/);
    const port = Number(lines[0]);
    if (port > 0) {
      const page = await endpoint(port);
      return { child: null, port, profile, websocketUrl: page.webSocketDebuggerUrl, targetId: page.id };
    }
  } catch { /* stale or absent endpoint; start Chrome below */ }

  const executable = await chromeExecutable();
  try { await fs.rm(activePortFile, { force: true }); } catch { /* */ }
  const child = spawn(executable, [
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--start-maximized',
    'about:blank',
  ], { stdio: 'ignore', windowsHide: false });

  const started = Date.now();
  let lastError = '';
  while (Date.now() - started < 30_000) {
    if (child.exitCode !== null) throw new Error(`Chrome exited during startup (code ${child.exitCode}).`);
    try {
      const lines = (await fs.readFile(activePortFile, 'utf8')).trim().split(/\r?\n/);
      const port = Number(lines[0]);
      if (port > 0) {
        const page = await endpoint(port);
        return { child, port, profile, websocketUrl: page.webSocketDebuggerUrl, targetId: page.id };
      }
    } catch (e: any) { lastError = String(e?.message ?? e); }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  try { child.kill(); } catch { /* */ }
  throw new Error(`Chrome did not expose its local control endpoint within 30 seconds. ${lastError}`);
}

async function sessionFor(botId: string): Promise<BrowserSession> {
  let pending = sessions.get(botId);
  if (pending) {
    try {
      const session = await pending;
      // Refresh the page target on every operation. This recovers from a closed tab
      // and detects Chrome exits instead of leaving the Bot stuck on a stale socket.
      const page = await endpoint(session.port);
      session.websocketUrl = page.webSocketDebuggerUrl;
      session.targetId = page.id;
      return session;
    } catch {
      if (sessions.get(botId) === pending) sessions.delete(botId);
      pending = undefined;
    }
  }
  if (!pending) {
    pending = launch(botId);
    sessions.set(botId, pending);
    pending.catch(() => { if (sessions.get(botId) === pending) sessions.delete(botId); });
  }
  return pending;
}

async function cdp<T = any>(session: BrowserSession, method: string, params: Record<string, unknown> = {}): Promise<T> {
  const socket = new WebSocket(session.websocketUrl, { handshakeTimeout: 10_000 });
  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  try {
    const result = await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Chrome command timed out: ${method}`)), 15_000);
      const onMessage = (data: WebSocket.RawData) => {
        let message: CdpReply;
        try { message = JSON.parse(data.toString()); } catch { return; }
        if (message.id !== 1) return;
        clearTimeout(timer);
        socket.off('message', onMessage);
        if (message.error) reject(new Error(message.error.message ?? `Chrome command failed: ${method}`));
        else resolve(message.result as T);
      };
      socket.on('message', onMessage);
      socket.send(JSON.stringify({ id: 1, method, params }), (error) => {
        if (error) { clearTimeout(timer); socket.off('message', onMessage); reject(error); }
      });
    });
    return result;
  } finally {
    socket.close();
  }
}

function safePageUrl(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('Enter a complete website address beginning with https:// or http://.'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('For safety, the local browser only opens HTTP and HTTPS websites.');
  return url.toString();
}

async function evaluate<T>(session: BrowserSession, expression: string): Promise<T> {
  const response = await cdp<any>(session, 'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.text ?? 'Browser page evaluation failed.');
  return response.result?.value as T;
}

export async function browserNavigate(botId: string, address: string) {
  const url = safePageUrl(address);
  const session = await sessionFor(botId);
  await cdp(session, 'Page.enable');
  const previousUrl = await evaluate<string>(session, 'location.href').catch(() => '');
  const navigation = await cdp<{ errorText?: string }>(session, 'Page.navigate', { url });
  if (navigation?.errorText) throw new Error('Chrome could not navigate to ' + url + ': ' + navigation.errorText);
  // Page.navigate returns before the document has loaded. Wait for a changed URL
  // and a complete document so we don't accidentally report the previous page.
  let page: { title: string; url: string; text: string; readyState: string } | null = null;
  const deadline = Date.now() + 15_000;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      page = await evaluate<{ title: string; url: string; text: string; readyState: string }>(
        session,
        '({title:document.title,url:location.href,text:(document.body?.innerText||"").slice(0,1200),readyState:document.readyState})',
      );
      if (page.url.startsWith('chrome-error://') || (page.readyState === 'complete' && (page.url !== previousUrl || previousUrl === url))) break;
    } catch (error: any) {
      lastError = String(error?.message ?? error);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  if (!page) throw new Error('Chrome navigation did not produce a readable page for ' + url + '. ' + lastError);
  if (page.url === previousUrl && previousUrl !== url) throw new Error('Chrome did not finish navigating away from ' + previousUrl + ' to ' + url + ' within 15 seconds.');
  if (page.url === 'about:blank' || page.url === 'chrome://newtab/') throw new Error('Chrome did not leave its blank tab after navigating to ' + url + '. Check the browser process and network connection.');
  const networkError = page.text.match(/(ERR_[A-Z0-9_]+|This site can.t be reached|DNS_PROBE_[A-Z_]+|Unable to connect|The connection has timed out)/i)?.[0];
  if (page.url.startsWith('chrome-error://') || networkError) throw new Error('Chrome opened its network error page for ' + url + ': ' + (networkError ?? page.title) + '. Run internet_check to diagnose the connection.');
  return { title: page.title, url: page.url, screenshot: await browserScreenshot(botId) };
}
export async function browserRead(botId: string) {
  const session = await sessionFor(botId);
  return evaluate<{ title: string; url: string; text: string; controls: { selector: string; tag: string; type?: string; text: string; label: string }[] }>(
    session,
    `(() => {
      const selectorFor = (el) => {
        if (el.id) return "#" + CSS.escape(el.id);
        const attr = ["data-testid","name","aria-label","placeholder"].find((key) => el.getAttribute(key));
        if (attr) {
          const value = el.getAttribute(attr);
          const candidate = el.tagName.toLowerCase() + "[" + attr + "=\"" + CSS.escape(value) + "\"]";
          if (document.querySelectorAll(candidate).length === 1) return candidate;
        }
        const parts = [];
        let node = el;
        while (node && node.nodeType === 1 && parts.length < 5) {
          let part = node.tagName.toLowerCase();
          const siblings = node.parentElement ? Array.from(node.parentElement.children).filter((s) => s.tagName === node.tagName) : [];
          if (siblings.length > 1) part += ":nth-of-type(" + (siblings.indexOf(node) + 1) + ")";
          parts.unshift(part);
          node = node.parentElement;
        }
        return parts.join(" > ");
      };
      const controls = Array.from(document.querySelectorAll("a,button,input,textarea,select,[role=button],[contenteditable=true]"))
        .filter((el) => !!(el.getClientRects().length) && getComputedStyle(el).visibility !== "hidden")
        .slice(0,100)
        .map((el) => ({
          selector: selectorFor(el),
          tag: el.tagName.toLowerCase(),
          type: el.getAttribute("type") || undefined,
          text: (el.innerText || el.getAttribute("value") || "").trim().slice(0,120),
          label: (el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("name") || "").slice(0,120)
        }));
      return {title:document.title,url:location.href,text:(document.body?.innerText||"").slice(0,18000),controls};
    })()`,
  );
}

export async function browserScreen(botId: string) {
  const session = await sessionFor(botId);
  const [shot, info] = await Promise.all([
    cdp<{ data: string }>(session, 'Page.captureScreenshot', { format: 'jpeg', quality: 70, captureBeyondViewport: false }),
    evaluate<{ width: number; height: number; url: string; title: string }>(session, '({width:window.innerWidth,height:window.innerHeight,url:location.href,title:document.title})'),
  ]);
  return { screenshot: shot.data, ...info };
}

export async function browserClickAt(botId: string, x: number, y: number) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > 10000 || y > 10000) throw new Error('Invalid screen coordinates.');
  const session = await sessionFor(botId);
  await cdp(session, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await cdp(session, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  return { ok: true };
}

export async function browserTypeFocused(botId: string, text: string) {
  if (text.length > 10000) throw new Error('Text entry is limited to 10,000 characters.');
  const session = await sessionFor(botId);
  await cdp(session, 'Input.insertText', { text });
  return { ok: true };
}

export async function browserPressKey(botId: string, key: string) {
  const allowed = new Set(['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', ' ']);
  if (!allowed.has(key)) throw new Error('Unsupported key.');
  const session = await sessionFor(botId);
  await cdp(session, 'Input.dispatchKeyEvent', { type: 'keyDown', key });
  await cdp(session, 'Input.dispatchKeyEvent', { type: 'keyUp', key });
  return { ok: true };
}

export async function browserScreenshot(botId: string) {
  const session = await sessionFor(botId);
  const result = await cdp<{ data: string }>(session, 'Page.captureScreenshot', { format: 'jpeg', quality: 65, captureBeyondViewport: false });
  return result.data;
}

export async function browserClick(botId: string, selector: string) {
  if (selector.length > 1000) throw new Error('The CSS selector is too long.');
  const session = await sessionFor(botId);
  const encoded = JSON.stringify(selector);
  return evaluate<{ ok: boolean; detail: string }>(
    session,
    `(() => {
      const el=document.querySelector(${encoded});
      if(!el) return {ok:false,detail:"No element matches that CSS selector."};
      if(!el.getClientRects().length || getComputedStyle(el).visibility==="hidden") return {ok:false,detail:"That element is not visible."};
      if(el.matches(":disabled") || el.getAttribute("aria-disabled")==="true") return {ok:false,detail:"That element is disabled."};
      el.scrollIntoView({block:"center"});
      el.click();
      return {ok:true,detail:"Clicked "+(el.innerText||el.getAttribute("aria-label")||el.tagName).toString().slice(0,180)};
    })()`,
  ).then((r) => { if (!r.ok) throw new Error(r.detail); return r; });
}

export async function browserType(botId: string, selector: string, text: string) {
  if (selector.length > 1000) throw new Error('The CSS selector is too long.');
  if (text.length > 10_000) throw new Error('Text entry is limited to 10,000 characters per action.');
  const session = await sessionFor(botId);
  const encodedSelector = JSON.stringify(selector);
  const encodedText = JSON.stringify(text);
  return evaluate<{ ok: boolean; detail: string }>(
    session,
    `(() => {
      const el=document.querySelector(${encodedSelector});
      if(!el) return {ok:false,detail:"No element matches that CSS selector."};
      if(!el.getClientRects().length || getComputedStyle(el).visibility==="hidden") return {ok:false,detail:"That field is not visible."};
      if(el.matches(":disabled") || el.getAttribute("aria-disabled")==="true") return {ok:false,detail:"That field is disabled."};
      el.focus();
      if(el instanceof HTMLSelectElement) {
        const wanted=${encodedText}.trim().toLocaleLowerCase();
        const option=Array.from(el.options).find((o) => o.value.toLocaleLowerCase()===wanted || o.label.toLocaleLowerCase()===wanted || o.text.trim().toLocaleLowerCase()===wanted);
        if(!option) return {ok:false,detail:"No dropdown option matches that value or label."};
        el.value=option.value;
      } else if(el.isContentEditable) {
        el.textContent=${encodedText};
      } else if(el instanceof HTMLTextAreaElement) {
        if(el.readOnly) return {ok:false,detail:"That field is read-only."};
        const d=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value");
        if(!d?.set) return {ok:false,detail:"That element is not an editable text field."};
        d.set.call(el,${encodedText});
      } else if(el instanceof HTMLInputElement && ["text","search","email","url","tel","password","number"].includes(el.type)) {
        if(el.readOnly) return {ok:false,detail:"That field is read-only."};
        const d=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value");
        if(!d?.set) return {ok:false,detail:"That element is not an editable text field."};
        d.set.call(el,${encodedText});
      } else {
        return {ok:false,detail:"Only visible text fields, textareas, and editable regions can receive text."};
      }
      el.dispatchEvent(new Event("input",{bubbles:true}));
      el.dispatchEvent(new Event("change",{bubbles:true}));
      return {ok:true,detail:"Entered text into the selected field."};
    })()`,
  ).then((r) => { if (!r.ok) throw new Error(r.detail); return r; });
}

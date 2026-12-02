import { useEffect, useRef, useState } from 'react';
import type RFBType from '@novnc/novnc';
import { BotAvatarFor } from '../avatar/BotAvatar';
import { api } from '../lib/api';
import { botVars } from '../lib/colors';
import { useSelectedBot, useStore } from '../store';
import { computerStatusText } from './DetailsPanel';
import { Icon } from './Icon';

type Mode = 'watch' | 'control';
type Conn = 'connecting' | 'connected' | 'disconnected' | 'error';
type LocalScreen = { screenshot: string; width: number; height: number; url: string; title: string };

/** Fullscreen computer stage: noVNC over our relay. Watch mode is view-only; Take control reconnects with mode=control. */
export function ComputerViewer() {
  const bot = useSelectedBot();
  const computer = useStore((s) => s.computer);
  const set = useStore((s) => s.set);
  const screenRef = useRef<HTMLDivElement>(null);
  const rfbRef = useRef<RFBType | null>(null);
  const [mode, setMode] = useState<Mode>('watch');
  const [conn, setConn] = useState<Conn>('connecting');
  const [attempt, setAttempt] = useState(0);
  const [localScreen, setLocalScreen] = useState<LocalScreen | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localUrl, setLocalUrl] = useState('https://www.google.com');
  const [localText, setLocalText] = useState('');
  const [localBusy, setLocalBusy] = useState(false);
  const localMode = computer?.desktopAvailable === false;
  const running = computer?.status === 'running';
  const close = () => set({ viewerOpen: false });

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      // In control mode Escape belongs to the remote desktop.
      if (e.key === 'Escape' && mode === 'watch') { e.preventDefault(); close(); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  useEffect(() => {
    if (!bot || !localMode) return;
    let alive = true;
    const load = async () => {
      try {
        const response = await fetch(`/api/bots/${encodeURIComponent(bot.id)}/local-screen`, { credentials: 'include' });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? 'Could not reach this Bot’s browser');
        if (alive) { setLocalScreen(data); setLocalError(null); }
      } catch (e) { if (alive) setLocalError((e as Error).message); }
    };
    void load();
    const timer = window.setInterval(() => { void load(); }, 1500);
    return () => { alive = false; window.clearInterval(timer); };
  }, [bot?.id, localMode]);

  const localAction = async (action: string, body: Record<string, unknown>) => {
    if (!bot) return;
    setLocalBusy(true); setLocalError(null);
    try {
      const response = await fetch(`/api/bots/${encodeURIComponent(bot.id)}/local-screen/${action}`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? 'Browser action failed');
      if (action === 'navigate') setLocalScreen(data);
    } catch (e) { setLocalError((e as Error).message); }
    finally { setLocalBusy(false); }
  };

  useEffect(() => {
    if (!bot || !running || !screenRef.current) return;
    let disposed = false;
    let rfb: RFBType | null = null;
    let connectionTimer: number | undefined;
    const failIfStillConnecting = () => {
      if (!disposed) setConn((current) => current === 'connecting' ? 'error' : current);
    };
    setConn('connecting');
    // A relay can accept the WebSocket but stall during the VNC handshake. noVNC
    // does not always emit a disconnect event for every failed handshake, so bound
    // the connecting state and give the user a usable retry instead of a spinner.
    connectionTimer = window.setTimeout(failIfStillConnecting, 25_000);
    (async () => {
      const { default: RFB } = await import('@novnc/novnc');
      if (disposed || !screenRef.current) return;
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const url = `${proto}://${location.host}/api/bots/${encodeURIComponent(bot.id)}/screen?mode=${mode}`;
      rfb = new RFB(screenRef.current, url, { shared: true });
      rfb.viewOnly = mode === 'watch';
      rfb.scaleViewport = true;
      rfb.resizeSession = false;
      rfb.background = 'transparent';
      rfb.focusOnClick = mode === 'control';
      rfb.addEventListener('connect', () => {
        if (disposed) return;
        if (connectionTimer !== undefined) window.clearTimeout(connectionTimer);
        setConn('connected');
        if (mode === 'control') rfb?.focus();
      });
      rfb.addEventListener('disconnect', (e) => {
        if (connectionTimer !== undefined) window.clearTimeout(connectionTimer);
        if (!disposed) setConn((e as CustomEvent<{ clean: boolean }>).detail?.clean ? 'disconnected' : 'error');
      });
      rfb.addEventListener('securityfailure', () => {
        if (connectionTimer !== undefined) window.clearTimeout(connectionTimer);
        if (!disposed) setConn('error');
      });
      rfbRef.current = rfb;
    })().catch(() => {
      if (connectionTimer !== undefined) window.clearTimeout(connectionTimer);
      if (!disposed) setConn('error');
    });
    return () => {
      disposed = true;
      if (connectionTimer !== undefined) window.clearTimeout(connectionTimer);
      try { rfb?.disconnect(); } catch { /* already closed */ }
      rfbRef.current = null;
      if (screenRef.current) screenRef.current.innerHTML = '';
    };
  }, [bot?.id, running, mode, attempt]);

  if (!bot) return null;
  const busy = computer?.status === 'starting' || computer?.status === 'resuming' || computer?.status === 'creating';

  return (
    <div className="viewer" role="dialog" aria-modal="true" aria-label={`${bot.name}'s computer`} style={botVars(bot.avatarColor)}>
      <div className="viewer__scrim" onClick={mode === 'watch' ? close : undefined} />
      <div className="viewer__top">
        <div className="viewer__title">
          <BotAvatarFor bot={bot} size={24} />
          <span>{bot.name}'s computer</span>
          <span className="viewer__status">{localMode ? 'Local browser' : computer?.desktopAvailable && !computer.orgoId ? 'Linux PC' : computerStatusText(computer)}</span>
        </div>
        <button type="button" className="viewer__close" onClick={close} aria-label="Close computer"><Icon name="close" color="#FFFFFF" /></button>
      </div>

      <div className="viewer__stage">
        {localMode ? (
          <div className="viewer__local">
            <div className="viewer__local-head">
              <span>Separate persistent Chrome profile for {bot.name} · browser workspace, not a separate operating-system desktop</span>
              <form onSubmit={(e) => { e.preventDefault(); void localAction('navigate', { url: localUrl }); }}>
                <input aria-label="Website address" value={localUrl} onChange={(e) => setLocalUrl(e.target.value)} placeholder="https://example.com" />
                <button type="submit" disabled={localBusy}>Go</button>
              </form>
            </div>
            {localScreen ? (
              <div className={`viewer__local-screen${mode === 'control' ? ' is-control' : ''}`} tabIndex={0} onKeyDown={(e) => {
                if (mode !== 'control' || e.ctrlKey || e.metaKey || e.altKey) return;
                if (e.key.length === 1) { e.preventDefault(); void localAction('type', { text: e.key }); }
                else if (['Enter','Tab','Escape','Backspace','Delete','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End','PageUp','PageDown',' '].includes(e.key)) { e.preventDefault(); void localAction('key', { key: e.key }); }
              }}>
                <img alt={`${bot.name}'s browser screen`} src={`data:image/jpeg;base64,${localScreen.screenshot}`} draggable={false} onClick={(e) => {
                  if (mode !== 'control') return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  void localAction('click', { x: (e.clientX - rect.left) * localScreen.width / rect.width, y: (e.clientY - rect.top) * localScreen.height / rect.height });
                  e.currentTarget.parentElement?.focus();
                }} />
              </div>
            ) : <div className="viewer__overlay">{localError ?? 'Starting this Bot’s private browser…'}</div>}
            <div className="viewer__local-tools">
              <input aria-label="Text to type into browser" value={localText} onChange={(e) => setLocalText(e.target.value)} placeholder="Text to type into the focused page field" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void localAction('type', { text: localText }); setLocalText(''); } }} />
              <button type="button" disabled={mode !== 'control' || localBusy || !localText} onClick={() => { void localAction('type', { text: localText }); setLocalText(''); }}>Type into page</button>
              <button type="button" disabled={mode !== 'control' || localBusy} onClick={() => void localAction('key', { key: 'Enter' })}>Enter</button>
            </div>
            {localError && <div className="viewer__local-error">{localError}</div>}
          </div>
        ) : running ? (
          <>
            <div ref={screenRef} className={`viewer__screen${mode === 'control' ? ' is-control' : ''}`} />
            {conn !== 'connected' && (
              <div className="viewer__overlay">
                {conn === 'connecting' ? 'Connecting to the screen…' : (
                  <>
                    <span>{conn === 'error' ? 'Couldn’t reach the screen.' : 'Disconnected.'}</span>
                    <button type="button" className="btn btn--light" onClick={() => setAttempt((n) => n + 1)}>Reconnect</button>
                  </>
                )}
              </div>
            )}
          </>
        ) : (
          <div className="viewer__overlay viewer__overlay--asleep">
            <span className="viewer__sleep-face"><i /><i /></span>
            <span>{busy ? computerStatusText(computer) : 'The computer is asleep.'}</span>
            {!busy && <button type="button" className="btn btn--light" onClick={() => api.ensureComputer().catch(() => {})}>Wake computer</button>}
            {computer?.error && <span className="viewer__err">{computer.error}</span>}
          </div>
        )}
      </div>

      {(localMode || running) && (
        <div className={`viewer__bar${mode === 'control' ? ' is-control' : ''}`}>
          {mode === 'watch' ? (
            <>
              <span className="viewer__bar-text"><b>Watching</b> · Take control to use the mouse and keyboard</span>
              <button type="button" className="btn btn--light" onClick={() => setMode('control')}>Take control</button>
            </>
          ) : (
            <>
              <span className="viewer__bar-text"><span className="viewer__live-dot" /> <b>You're in control</b></span>
              <button type="button" className="btn btn--light" onClick={() => setMode('watch')}>I'm done</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

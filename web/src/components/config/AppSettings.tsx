import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Toolkit } from '@shared/types';
import { BotAvatarFor } from '../../avatar/BotAvatar';
import { configApi, type ComputerDetails } from '../../lib/configApi';
import { relativeShort } from '../../lib/time';
import { useConfigUI, type AppSection, type Theme } from '../../configStore';
import { useStore } from '../../store';
import { computerStatusText } from '../DetailsPanel';
import { Icon } from '../Icon';
import { ToolkitLogo } from '../ToolkitLogo';
import { Glyph } from './glyphs';
import { ConfirmButton } from './ui';

const SECTIONS: { id: AppSection; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'computer', label: 'Computer' },
  { id: 'permissions', label: 'Permissions' },
  { id: 'apps', label: 'Connected apps' },
  { id: 'account', label: 'Account' },
];

/** Full-window settings page, opened from the account menu. */
export function AppSettings() {
  const section = useConfigUI((s) => s.appSettings);
  const close = useConfigUI((s) => s.closeAppSettings);
  const open = useConfigUI((s) => s.openAppSettings);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.modal-root')) { e.preventDefault(); close(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [close]);
  if (!section) return null;
  return createPortal(
    <div className="app-settings" role="dialog" aria-modal="true" aria-label="Settings">
      <aside className="app-settings__nav">
        <button type="button" className="app-settings__back" onClick={close}><Glyph name="arrow_left" size={14} /> Back to Bots</button>
        <div className="app-settings__heading">Settings</div>
        {SECTIONS.map((s) => (
          <button key={s.id} type="button" className={`cfg-nav__item${section === s.id ? ' is-active' : ''}`} onClick={() => open(s.id)} aria-current={section === s.id || undefined}>
            {s.label}
          </button>
        ))}
      </aside>
      <div className="app-settings__main">
        <button type="button" className="app-settings__close icon-btn" onClick={close} aria-label="Close settings" title="Close (Esc)"><Icon name="close" opacity={0.8} /></button>
        <div className="app-settings__page">
          {section === 'general' && <GeneralSection />}
          {section === 'computer' && <ComputerSection />}
          {section === 'permissions' && <PermissionsSection />}
          {section === 'apps' && <AppsSection />}
          {section === 'account' && <AccountSection />}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function PageHead({ title, sub }: { title: string; sub?: string }) {
  return (
    <div className="app-settings__head">
      <h1>{title}</h1>
      {sub && <p>{sub}</p>}
    </div>
  );
}


function UpdatesSection() {
  const [update, setUpdate] = useState<Awaited<ReturnType<typeof configApi.checkUpdates>> | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [updateNote, setUpdateNote] = useState<string | null>(null);

  const check = async () => {
    setCheckingUpdate(true); setUpdateError(null); setUpdateNote(null);
    try { setUpdate(await configApi.checkUpdates()); }
    catch (e) { setUpdateError((e as Error).message); }
    finally { setCheckingUpdate(false); }
  };

  const install = async () => {
    if (!update?.updateAvailable) return;
    setInstalling(true); setUpdateError(null); setUpdateNote('Preparing your update. Your conversations, Bots, settings, and local data will be kept. The server will briefly restart.');
    try {
      await configApi.installUpdate(update.latestCommit);
      setUpdateNote('Update download started. Local Grokbot is restarting and will reload this page when it is ready.');
      const reloadWhenReady = async () => {
        try {
          const response = await fetch('/api/health', { cache: 'no-store' });
          if (response.ok) { window.location.reload(); return; }
        } catch { /* server is restarting */ }
        window.setTimeout(reloadWhenReady, 2500);
      };
      window.setTimeout(reloadWhenReady, 8000);
    } catch (e) { setUpdateError((e as Error).message); setUpdateNote(null); setInstalling(false); }
  };

  return (
    <section className="cfg-section">
      <div className="cfg-section__label">App updates</div>
      <div className="cfg-card">
        <div className="cfg-row">
          <div className="cfg-row__text">
            <div className="cfg-row__title">Keep Local Grokbot up to date</div>
            <div className="cfg-row__sub">Check GitHub and install the latest Windows build without downloading another ZIP.</div>
          </div>
          <button type="button" className="cfg-btn cfg-btn--secondary" disabled={checkingUpdate || installing} onClick={() => void check()}>{checkingUpdate ? 'Checking…' : 'Check for updates'}</button>
        </div>
        {update && <div className="cfg-row">
          <div className="cfg-row__text">
            <div className="cfg-row__title">{update.updateAvailable ? 'A new version is available' : 'You are up to date'}</div>
            <div className="cfg-row__sub">{update.releaseNotes} · {update.branch} · {update.latestCommit.slice(0, 7)}</div>
          </div>
          {update.updateAvailable && <button type="button" className="cfg-btn cfg-btn--primary" disabled={installing} onClick={() => void install()}>{installing ? 'Updating…' : 'Install update & restart'}</button>}
        </div>}
        {updateNote && <div className="cfg-field__hint">{updateNote}</div>}
        {updateError && <div className="cfg-error cfg-error--inset">{updateError}</div>}
        <div className="cfg-field__hint">Updates replace application code only. The updater backs up the current code, keeps your .env, database, browser profiles and local files, and attempts to restore the previous version if installation fails. A short server restart is required.</div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------

function ThemeTile({ value, label, current, onPick }: { value: Theme; label: string; current: Theme; onPick: (t: Theme) => void }) {
  return (
    <button type="button" role="radio" aria-checked={current === value} className={`theme-tile${current === value ? ' is-active' : ''}`} onClick={() => onPick(value)}>
      <span className={`theme-tile__art is-${value}`} aria-hidden>
        <span className="theme-tile__side" />
        <span className="theme-tile__pane"><i /><i /><b /></span>
      </span>
      <span className="theme-tile__label">{label}</span>
    </button>
  );
}

function GeneralSection() {
  const theme = useConfigUI((s) => s.theme);
  const setTheme = useConfigUI((s) => s.setTheme);
  const [providerSettings, setProviderSettings] = useState<Awaited<ReturnType<typeof configApi.modelProvider>> | null>(null);
  const [provider, setProvider] = useState<'ollama' | 'xai' | 'gemini' | 'openrouter' | 'deepseek'>('ollama');
  const [providerModel, setProviderModel] = useState('qwen3:4b');
  const [providerKey, setProviderKey] = useState('');
  const [providerBusy, setProviderBusy] = useState(false);
  const [providerNote, setProviderNote] = useState<string | null>(null);
  const [providerError, setProviderError] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<Awaited<ReturnType<typeof configApi.diagnostics>> | null>(null);
  const [checking, setChecking] = useState(false);
  const [diagnosticError, setDiagnosticError] = useState<string | null>(null);
  const check = useCallback(async () => {
    setChecking(true); setDiagnosticError(null);
    try { setDiagnostics(await configApi.diagnostics()); }
    catch (e) { setDiagnosticError((e as Error).message); }
    finally { setChecking(false); }
  }, []);
  useEffect(() => { configApi.modelProvider().then((v) => { setProviderSettings(v); setProvider(v.provider); setProviderModel(v.model); }).catch((e) => setProviderError((e as Error).message)); }, []);
  useEffect(() => { void check(); }, [check]);
  return (
    <>
      <PageHead title="General" />
      <section className="cfg-section">
        <div className="cfg-section__label">AI model provider</div>
        <div className="cfg-field__hint">Switch between your local model and cloud models. Cloud providers use their own API key; your key is stored encrypted on this server.</div>
        <div className="cfg-card">
          <label className="cfg-field"><span className="cfg-field__label">Provider</span>
            <select className="text-input" value={provider} onChange={(e) => { const next = e.target.value as typeof provider; setProvider(next); const found = providerSettings?.providers.find((p) => p.id === next); if (found) setProviderModel(found.defaultModel); setProviderNote(null); }}>
              <option value="ollama">Local · Ollama</option><option value="gemini">Google · Gemini</option><option value="openrouter">OpenRouter · many models</option><option value="deepseek">DeepSeek</option><option value="xai">xAI · Grok</option>
            </select>
          </label>
          <label className="cfg-field"><span className="cfg-field__label">Model name</span><input className="text-input" value={providerModel} onChange={(e) => setProviderModel(e.target.value)} placeholder="Model identifier" /></label>
          {provider !== 'ollama' && <label className="cfg-field"><span className="cfg-field__label">API key {providerSettings?.keyConfigured ? '(saved — leave blank to keep)' : ''}</span><input className="text-input" type="password" autoComplete="new-password" value={providerKey} onChange={(e) => setProviderKey(e.target.value)} placeholder={providerSettings?.keyConfigured ? '••••••••••••••••' : 'Paste provider API key'} /></label>}
          <div className="cfg-editor__actions">
            <button type="button" className="cfg-btn cfg-btn--primary" disabled={providerBusy || !providerModel.trim()} onClick={async () => { setProviderBusy(true); setProviderError(null); setProviderNote(null); try { const v = await configApi.saveModelProvider({ provider, model: providerModel, apiKey: providerKey || undefined }); setProviderSettings(v); setProviderKey(''); setProviderNote('Saved. New conversations will use this provider.'); } catch (e) { setProviderError((e as Error).message); } finally { setProviderBusy(false); } }}>{providerBusy ? 'Saving…' : 'Save provider'}</button>
            <button type="button" className="cfg-btn cfg-btn--secondary" disabled={providerBusy || (provider !== 'ollama' && !providerKey && !(providerSettings?.provider === provider && providerSettings.keyConfigured))} onClick={async () => { setProviderBusy(true); setProviderError(null); setProviderNote(null); try { const v = await configApi.saveModelProvider({ provider, model: providerModel, apiKey: providerKey || undefined }); setProviderSettings(v); setProviderKey(''); const test = await configApi.testModelProvider(); setProviderNote(`Connection successful · ${test.model}`); } catch (e) { setProviderError((e as Error).message); } finally { setProviderBusy(false); } }}>Save & test</button>
          </div>
          {providerNote && <div className="cfg-chip">{providerNote}</div>}{providerError && <div className="cfg-error">{providerError}</div>}
          <div className="cfg-field__hint">Switching providers affects new model requests. Cloud API usage may cost money. No automatic cloud fallback is enabled.</div>
        </div>
      </section>
      <UpdatesSection />
      <section className="cfg-section">
        <div className="cfg-section__label">Theme</div>
        <div className="theme-tiles" role="radiogroup" aria-label="Theme">
          <ThemeTile value="system" label="System" current={theme} onPick={setTheme} />
          <ThemeTile value="light" label="Light" current={theme} onPick={setTheme} />
          <ThemeTile value="dark" label="Dark" current={theme} onPick={setTheme} />
        </div>
        <div className="cfg-field__hint">System follows your device’s light or dark setting.</div>
      </section>
      <section className="cfg-section">
        <div className="cfg-row">
          <div className="cfg-section__label">Runtime diagnostics</div>
          <button type="button" className="cfg-btn cfg-btn--secondary" disabled={checking} onClick={() => void check()}>{checking ? 'Checking…' : 'Run checks'}</button>
        </div>
        <div className="cfg-card">
          {!diagnostics && !diagnosticError ? <div className="cfg-empty cfg-empty--flat">Checking local services…</div> : null}
          {diagnosticError && <div className="cfg-error cfg-error--inset">{diagnosticError}</div>}
          {diagnostics?.checks.map((item) => (
            <div key={item.name} className="cfg-row">
              <div className="cfg-row__text"><div className="cfg-row__title">{item.name}</div><div className="cfg-row__sub">{item.detail}</div></div>
              <span className="cfg-chip">{item.status === 'ok' ? 'Ready' : item.status === 'warning' ? 'Optional' : 'Needs attention'}</span>
            </div>
          ))}
          {diagnostics && <div className="cfg-field__hint">Last checked {new Date(diagnostics.checkedAt).toLocaleTimeString()} · These checks do not send your chat content anywhere.</div>}
        </div>
      </section>
    </>
  );
}

// ---------------------------------------------------------------------------

const screenLabel = (id: string) => (id === 'default' ? 'Main screen' : `Screen ${Number(id.replace('screen-', '')) - 98 || id}`);

function ComputerSection() {
  const computer = useStore((s) => s.computer);
  const bots = useStore((s) => s.bots);
  const selectBot = useStore((s) => s.selectBot);
  const setStore = useStore((s) => s.set);
  const localOnly = computer?.desktopAvailable === false;
  const [details, setDetails] = useState<ComputerDetails | null>(null);
  const [busy, setBusy] = useState<'wake' | 'sleep' | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const load = useCallback(() => { configApi.computerDetails().then(setDetails).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load, computer?.status, computer?.screens.length]);

  const status = computer?.status ?? details?.computer.status;
  const running = status === 'running';
  const transitioning = status === 'starting' || status === 'resuming' || status === 'creating' || status === 'suspending';
  const act = async (kind: 'wake' | 'sleep') => {
    setBusy(kind); setNote(null);
    try { kind === 'wake' ? await configApi.wake() : await configApi.sleep(); }
    catch (e) { setNote((e as Error).message); }
    finally { setBusy(null); }
  };
  const byId = new Map(bots.map((b) => [b.id, b]));

  return (
    <>
      <PageHead title="Computer" sub={localOnly ? "Each Bot has its own persistent Chrome profile and browser workspace on this PC." : "Your Bots share one cloud computer. Each Bot works on its own screen."} />
      {localOnly ? (
        <section className="cfg-section">
          <div className="cfg-section__label">Your Bots’ browser workspaces</div>
          <div className="cfg-card">
            {bots.map((bot) => (
              <div key={bot.id} className="cfg-row">
                <BotAvatarFor bot={bot} size={28} />
                <div className="cfg-row__text"><div className="cfg-row__title">{bot.name}</div><div className="cfg-row__sub">Private Chrome profile · saved between sessions</div></div>
                <button type="button" className="cfg-btn cfg-btn--primary" onClick={() => { selectBot(bot.id); setStore({ viewerOpen: true }); }}>Open browser</button>
              </div>
            ))}
          </div>
          <div className="cfg-field__hint">These are separate browser profiles and files, not separate Windows accounts or isolated virtual machines. Full Linux desktops are still a separate feature.</div>
        </section>
      ) : (
        <>
      <section className="cfg-section">
        <div className="cfg-card">
          <div className="cfg-row">
            <span className={`computer-status-dot is-${running ? 'on' : transitioning ? 'busy' : 'off'}`} aria-hidden />
            <div className="cfg-row__text">
              <div className="cfg-row__title">Bots’ computer · {computerStatusText(computer ?? null)}</div>
              <div className="cfg-row__sub">
                {details ? `Goes to sleep after ${details.hibernation.idleMinutes} idle minutes when nobody is watching. Starts again on its own once a Bot has work.` : 'Checking…'}
              </div>
            </div>
            {running || status === 'suspending' ? (
              <button type="button" className="cfg-btn cfg-btn--secondary" disabled={!running || !!busy} onClick={() => act('sleep')}>{busy === 'sleep' || status === 'suspending' ? 'Going to sleep…' : 'Sleep'}</button>
            ) : (
              <button type="button" className="cfg-btn cfg-btn--primary" disabled={transitioning || !!busy} onClick={() => act('wake')}>{busy === 'wake' || transitioning ? 'Waking…' : 'Wake'}</button>
            )}
          </div>
          {computer?.error && status === 'error' && <div className="cfg-error cfg-error--inset">{computer.error}</div>}
          {note && <div className="cfg-error cfg-error--inset">{note}</div>}
        </div>
      </section>

      <section className="cfg-section">
        <div className="cfg-section__label">Screens in use</div>
        <div className="cfg-card">
          {!details ? <div className="cfg-empty cfg-empty--flat">Loading…</div> : details.screens.length === 0 ? (
            <div className="cfg-empty cfg-empty--flat">No Bot has used the computer yet.</div>
          ) : details.screens.map((s) => {
            const bot = byId.get(s.botId);
            return (
              <div key={s.botId} className="cfg-row">
                {bot ? <BotAvatarFor bot={bot} size={28} /> : <span className="cfg-row__ph" />}
                <div className="cfg-row__text">
                  <div className="cfg-row__title">{bot?.name ?? 'Removed Bot'}</div>
                  <div className="cfg-row__sub">{screenLabel(s.screenId)} · used {relativeShort(s.lastUsedAt) === 'now' ? 'just now' : `${relativeShort(s.lastUsedAt)}${/^\d/.test(relativeShort(s.lastUsedAt)) ? ' ago' : ''}`}</div>
                </div>
                <ConfirmButton
                  className="cfg-btn cfg-btn--secondary"
                  confirmLabel="Reset screen"
                  disabled={!running}
                  title={running ? 'Closes everything open on this screen' : 'Wake the computer first'}
                  onConfirm={async () => { try { await configApi.resetScreen(s.botId); setNote(null); load(); } catch (e) { setNote((e as Error).message); } }}
                >
                  Reset
                </ConfirmButton>
              </div>
            );
          })}
        </div>
        <div className="cfg-field__hint">Reset closes every window on that Bot’s screen, so it starts clean next time. Up to 4 Bots can have a screen at once.</div>
      </section>
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------

function humanizeTool(slug: string): { app: string; action: string } {
  const parts = slug.split(/[_:]/).filter(Boolean);
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
  if (parts.length < 2) return { app: cap(slug), action: '' };
  return { app: cap(parts[0]), action: cap(parts.slice(1).join(' ')) };
}

function PermissionsSection() {
  const [policies, setPolicies] = useState<{ tool: string; mode: string }[] | null>(null);
  const load = useCallback(() => { configApi.policies().then((r) => setPolicies(r.policies)).catch(() => setPolicies([])); }, []);
  useEffect(() => { load(); }, [load]);
  return (
    <>
      <PageHead title="Permissions" sub="Actions your Bots can take without asking first. Remove one and they’ll ask again next time." />
      <section className="cfg-section">
        <div className="cfg-card">
          {policies === null ? <div className="cfg-empty cfg-empty--flat">Loading…</div> : policies.length === 0 ? (
            <div className="cfg-empty cfg-empty--flat">Nothing here yet. When you choose “Always allow” on an approval, it shows up here.</div>
          ) : policies.map((p) => {
            const h = humanizeTool(p.tool);
            return (
              <div key={p.tool} className="cfg-row">
                <div className="cfg-row__text">
                  <div className="cfg-row__title">{h.app}{h.action ? ` · ${h.action}` : ''}</div>
                  <div className="cfg-row__sub">{p.mode === 'always_allow' ? 'Always allowed' : p.mode === 'blocked' ? 'Never allowed' : 'Asks first'} · <code className="cfg-code">{p.tool}</code></div>
                </div>
                <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => configApi.deletePolicy(p.tool).then(load).catch(() => {})}>Ask again</button>
              </div>
            );
          })}
        </div>
      </section>
    </>
  );
}

// ---------------------------------------------------------------------------

function AppsSection() {
  const version = useStore((s) => s.connectionsVersion);
  const [apps, setApps] = useState<Toolkit[] | null>(null);
  useEffect(() => { configApi.connectedApps().then((r) => setApps(r.connectedApps ?? [])).catch(() => setApps([])); }, [version]);
  const openApps = (search?: string) => { useConfigUI.getState().closeAppSettings(); if (search) window.history.replaceState(null, '', `${window.location.pathname}?connect=${encodeURIComponent(search)}`); useStore.getState().setModal('apps'); };
  return (
    <>
      <PageHead title="Connected apps" sub="Apps your Bots can use for you, like email, calendar and docs." />
      <section className="cfg-section">
        <div className="cfg-card">
          <div className="cfg-row">
            <div className="cfg-row__text">
              <div className="cfg-row__title">{apps === null ? 'Checking…' : apps.length ? `${apps.length} app${apps.length === 1 ? '' : 's'} connected` : 'No apps connected yet'}</div>
              <div className="cfg-row__sub">Bots ask before doing anything that changes data in an app.</div>
            </div>
            <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => openApps('calendar')}>Connect calendar</button>
            <button type="button" className="cfg-btn cfg-btn--primary" onClick={() => openApps()}>{apps?.length ? 'Manage apps' : 'Connect apps'}</button>
          </div>
          <div className="cfg-field__hint">Choose Google Calendar or Outlook from the filtered results and authorize access. Then ask a Bot: “What’s on my calendar today?” This connects your calendar account; it does not pair the phone itself.</div>
          {apps?.map((a) => (
            <div key={a.slug} className="cfg-row">
              <ToolkitLogo name={a.name} logo={a.logo} size={28} radius={7} />
              <div className="cfg-row__text">
                <div className="cfg-row__title">{a.name}</div>
                {a.description && <div className="cfg-row__sub">{a.description}</div>}
              </div>
              <span className="cfg-chip">Connected</span>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}

// ---------------------------------------------------------------------------

function AccountSection() {
  const user = useStore((s) => s.user);
  const [busy, setBusy] = useState(false);
  const initials = (user?.name ?? user?.email ?? '?').trim().split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  return (
    <>
      <PageHead title="Account" />
      <section className="cfg-section">
        <div className="cfg-card">
          <div className="cfg-row">
            <span className="account__initials">{initials}</span>
            <div className="cfg-row__text">
              <div className="cfg-row__title">{user?.name}</div>
              <div className="cfg-row__sub">{user?.email}</div>
            </div>
            <button type="button" className="cfg-btn cfg-btn--secondary" disabled={busy} onClick={async () => { setBusy(true); await configApi.logout().catch(() => {}); location.reload(); }}>
              {busy ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
        </div>
      </section>
    </>
  );
}

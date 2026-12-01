import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { env } from './env.js';

const OWNER = 'joshuazwoody-glitch';
const REPOSITORY = 'local-grokbot';
const BRANCH = 'feature/local-windows-runtime';
// Baseline for ZIP installs made immediately before the updater was introduced.
const BASELINE_COMMIT = 'dd4a3b631bcc36dc460528d00513f898667312ed';
const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const STATE_PATH = path.join(path.dirname(env.dbPath), 'update-state.json');

function installedCommit(): string {
  try {
    const state = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')) as { commit?: string };
    if (state.commit && /^[a-f0-9]{40}$/i.test(state.commit)) return state.commit;
  } catch { /* first update from a ZIP install */ }
  return BASELINE_COMMIT;
}

export async function checkForUpdate() {
  if (process.platform !== 'win32') throw new Error('One-click updates are currently supported by the Windows local installer only.');
  const response = await fetch(`https://api.github.com/repos/${OWNER}/${REPOSITORY}/commits?sha=${encodeURIComponent(BRANCH)}&per_page=1`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'LocalGrokbot-Updater' },
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`GitHub update check failed (HTTP ${response.status}). Try again later.`);
  const commits = await response.json() as { sha?: string; commit?: { message?: string }; html_url?: string }[];
  const data = commits[0];
  if (!data?.sha || !/^[a-f0-9]{40}$/i.test(data.sha)) throw new Error('GitHub returned no valid commit for the update branch.');
  const current = installedCommit();
  return {
    currentCommit: current,
    latestCommit: data.sha,
    updateAvailable: current !== data.sha,
    branch: BRANCH,
    releaseNotes: (data.commit?.message ?? 'Latest development build').split('\\n')[0].slice(0, 160),
    checkedAt: new Date().toISOString(),
  };
}

export function beginUpdate(latestCommit: string) {
  if (process.platform !== 'win32') throw new Error('One-click updates are currently supported by the Windows local installer only.');
  if (!/^[a-f0-9]{40}$/i.test(latestCommit)) throw new Error('Invalid update version. Check GitHub again.');
  const script = path.join(PROJECT_ROOT, 'scripts', 'update-windows.ps1');
  if (!fs.existsSync(script)) throw new Error('The updater script is missing. Download the latest full installer ZIP first.');
  const child = spawn('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script,
    '-ProjectRoot', PROJECT_ROOT,
    '-WaitForPid', String(process.pid),
    '-LatestCommit', latestCommit,
    '-StatePath', STATE_PATH,
  ], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  setTimeout(() => process.exit(0), 900).unref();
  return { ok: true, restarting: true };
}

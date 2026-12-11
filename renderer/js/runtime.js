// Runtime libraries in the interface: the Settings page (views/settingsSchema.js),
// a game's Options, and the confirmation an automatic repair asks for.
//
// The work itself is in main/runtime.js; this module only keeps the last state
// the main process sent, and turns "confirm" into the launcher's dialog.

import { api, emit } from './state.js';
import { confirmDialog, infoDialog } from './ui/dialogs.js';
import { escapeHtml } from './util.js';
import { t } from './i18n.js';

export const runtime = {
  supported: !!(api && api.runtimeState),
  state: null,
  asked: false,
};

const PHASES = {
  idle: 'Idle',
  resolving: 'Reading the repository…',
  ready: 'Repository loaded',
  downloading: 'Downloading',
  verifying: 'Checking the download',
  confirm: 'Waiting for confirmation',
  installing: 'Installing',
  done: 'Done',
  error: 'Failed',
  cancelled: 'Cancelled',
};

/** A row's value: what the runtime is doing, in as few words as the row has. */
export function runtimeStatus(s = runtime.state) {
  if (!s) return runtime.supported ? 'Not loaded yet' : 'Not available in this build';
  if (!s.enabled) return 'Off';
  switch (s.phase) {
    case 'downloading':
    case 'verifying':
    case 'installing':
      return s.message || PHASES[s.phase];
    case 'ready':
      return s.message || t('{n} items ready', { n: s.repo.count });
    case 'confirm':
      return t('{n} ready to install', { n: (s.pending && s.pending.ids.length) || 0 });
    case 'done':
      return s.lastResult && s.lastResult.items && s.lastResult.items.length
        ? t('{n} installed', { n: s.lastResult.items.filter((i) => i.ok).length })
        : s.lastResult && s.lastResult.restored != null
          ? t('{n} files restored', { n: s.lastResult.restored })
          : 'Done';
    case 'error':
      return s.error || PHASES.error;
    default:
      return PHASES[s.phase] ? t(PHASES[s.phase]) : 'Idle';
  }
}

export function runtimeBusy(s = runtime.state) {
  return !!s && ['resolving', 'downloading', 'verifying', 'installing'].includes(s.phase);
}

export function installedLabel(s = runtime.state) {
  if (!s) return '';
  return `${(s.installed || []).length}/${(s.items || []).length}`;
}

function applyState(s) {
  runtime.state = s;
  emit('runtime', s);
  askToInstall(s);
}

/** An automatic repair downloaded what a crash needs: ask before running it. */
async function askToInstall(s) {
  if (!s || s.phase !== 'confirm' || !s.pending || runtime.asked) return;
  runtime.asked = true;
  const names = (s.items || []).filter((i) => (s.pending.ids || []).includes(i.id)).map((i) => i.name);
  const ok = await confirmDialog({
    title: t('Install the missing runtime libraries?'),
    message: `${names.map((n) => `• ${n}`).join('\n')}\n\n${t('The launcher downloaded these from the runtime repository. Installing them may ask for administrator rights.')}`,
    confirmLabel: t('Install'),
  });
  if (ok) {
    await api.runtimeApply().catch(() => {});
  } else {
    await api.runtimeCancel().catch(() => {});
  }
  runtime.asked = false;
}

/** Called once when the launcher starts: subscribe and read the current state. */
export function initRuntime() {
  if (!runtime.supported) return;
  api.on('runtime:state', applyState);
  api
    .runtimeState()
    .then((s) => {
      if (s) applyState(s);
    })
    .catch(() => {});
}

export async function loadRuntime() {
  if (!runtime.supported) return null;
  const s = await api.runtimeLoad();
  if (s) applyState(s);
  return s;
}

export async function repairRuntime({ gameId = null, ids = null, reason = '' } = {}) {
  if (!runtime.supported) return null;
  const s = await api.runtimeRepair({ gameId, ids, reason });
  if (s) applyState(s);
  return s;
}

export async function cancelRuntime() {
  if (!runtime.supported) return null;
  return api.runtimeCancel();
}

export async function rollbackRuntime() {
  if (!runtime.supported) return null;
  return api.runtimeRollback();
}

export async function checkLastCrash(gameId) {
  if (!runtime.supported) return null;
  return api.runtimeCheck(gameId);
}

export async function openRuntimeFolder() {
  if (!runtime.supported) return null;
  return api.runtimeOpenDir();
}

/** A game's Options: repair this game's runtime libraries, asking first. */
export async function repairForGame(game) {
  if (!game) return;
  if (!runtime.supported) {
    await infoDialog({
      title: t('Runtime Libraries'),
      html: escapeHtml(t('Runtime library repair is available in the Windows build of the launcher.')),
    });
    return;
  }
  const ok = await confirmDialog({
    title: t('Repair runtime libraries for {name}?', { name: game.name }),
    message: t('The launcher reads its runtime repository and installs what this game needs (Visual C++ Redistributable, DirectX). Windows may ask for administrator rights. The game is not touched while it runs.'),
    confirmLabel: t('Repair'),
  });
  if (!ok) return;
  await repairRuntime({ gameId: game.id, reason: 'options' }).catch(() => {});
}

// Runtime libraries: a one-click, configurable repository of the pieces games
// need before they run (Visual C++ redistributables, the DirectX runtime, and
// DLLs an open-source repository publishes).
//
// A repository is a JSON catalog (schema 1, see runtime-catalog.json and
// docs/runtime-repair.md). It can be the built-in one that ships with the
// launcher, a file on disk, or any HTTPS URL (a GitHub raw file, a release
// asset, a mirror). The launcher only downloads what a catalog describes, and
// checks every download before it is used: the catalog's SHA-256 when it has
// one, else the file's Authenticode signature (installers must be signed by
// the publisher the catalog names).
//
// When a game closes with an error a missing DLL explains (0xc0000135 "DLL not
// found", 0xc000007b "bad image", a named DLL such as msvcp140.dll), the
// matching catalog items are fetched and — by settings — either installed
// after a confirmation or at once. Nothing here touches a running game: the
// repair runs in the background, and every file it replaces is backed up.
//
// Files it writes into a game's folder only happen when the catalog item says
// destination "game" and Settings › Runtime Libraries › Allow DLL Files is on.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const SCHEMA = 1;
const KINDS = new Set(['installer', 'dll', 'archive']);
const ARCHS = new Set(['x64', 'x86', 'any']);
// Exit codes Windows uses when a game cannot start because of a DLL.
// The message is what Settings shows; the code is what a game's process exits with.
const DLL_CODES = {
  '0xc0000135': 'A required DLL was not found (0xc0000135).',
  '0xc000007b': 'A DLL or the game itself is not a valid image for this PC (0xc000007b).',
  '0xc0000142': 'A DLL failed to initialize (0xc0000142).',
  '0xc0000139': 'A DLL entry point was not found — usually an old or mismatched DLL (0xc0000139).',
  '0xc000012f': 'A DLL is corrupt or not a valid image (0xc000012f).',
};
const MAX_MANIFEST = 512 * 1024;
const MAX_ITEMS = 200;
const DEFAULT_TIMEOUT = 20; // seconds to wait for each request
const IDLE_DOWNLOAD_TIMEOUT = 45000;
const MAX_INSTALL_MS = 15 * 60 * 1000;
const CACHE_DAYS = 30;
// DLLs a redistributable package supplies. Only these count as "a missing
// runtime library": a game's log naming d3d11.dll (a feature problem, not a
// missing file) must not start a download.
const RUNTIME_MODULE = /^(msvcp\d+|msvcr\d+|vcruntime\d+(_\d+)?|concrt\d+|mfc\d+u?|vcomp\d+|vccorlib\d+|ucrtbase|api-ms-win-[\w.-]+|d3dx9_\d+|d3dx10_\d+|d3dx11_\d+|d3dcompiler_\d+|xinput\d+_\d+|xaudio2_\d+|x3daudio\d+_\d+|dinput8)\.dll$/i;

/** HTTPS, or a server on this PC (a mirror for testing). Nothing else is fetched. */
const isAllowedUrl = (url) => /^https:\/\//i.test(String(url || '')) || /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\//i.test(String(url || ''));

/* ---------------------------------------------------------------- */
/* Pure helpers (exported: the tests drive them directly)            */

/** "arch=auto&channel=stable" or a JSON object -> a plain object. Unknown shapes are dropped. */
function parseParams(text) {
  const s = String(text == null ? '' : text).trim();
  const out = {};
  if (!s) return out;
  if (s[0] === '{') {
    try {
      const o = JSON.parse(s);
      if (o && typeof o === 'object' && !Array.isArray(o)) {
        for (const [k, v] of Object.entries(o)) {
          if (/^[a-z0-9][a-z0-9_-]{0,31}$/i.test(k) && /^[a-z0-9._~:-]{0,128}$/i.test(String(v))) out[k.toLowerCase()] = String(v);
        }
        return out;
      }
    } catch {
      // Not JSON after all: read it as k=v pairs.
    }
  }
  for (const part of s.split(/[&\n]/)) {
    const i = part.indexOf('=');
    const k = (i < 0 ? part : part.slice(0, i)).trim();
    const v = i < 0 ? 'true' : part.slice(i + 1).trim();
    if (/^[a-z0-9][a-z0-9_-]{0,31}$/i.test(k) && /^[a-z0-9._~:-]{0,128}$/i.test(v)) out[k.toLowerCase()] = v;
  }
  return out;
}

/**
 * A repository URL with {placeholders} filled in. Extra parameters become the
 * query string only when the URL asks for them (append=1), so a signed or
 * already-parameterised URL is never changed behind the author's back.
 */
function buildRepoUrl(base, params, ctx = {}) {
  let url = String(base || '').trim();
  const used = new Set();
  url = url.replace(/\{([a-z0-9_]+)\}/gi, (_m, k) => {
    const key = String(k).toLowerCase();
    used.add(key);
    const v = ctx[key] != null ? ctx[key] : params[key];
    return v == null ? '' : encodeURIComponent(String(v));
  });
  if (params.append === '1' || params.append === 'true') {
    const rest = Object.entries(params).filter(([k]) => !used.has(k) && k !== 'append');
    if (rest.length) url += (url.includes('?') ? '&' : '?') + rest.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  }
  return url;
}

/** Windows exit code -> "0xc0000135". Node gives it as a signed number. */
function hexCode(code) {
  if (code == null || code === '' || !Number.isFinite(Number(code))) return null;
  const n = Number(code);
  if (!n) return null;
  return `0x${(n >>> 0).toString(16).padStart(8, '0')}`;
}

/** What a crash's message or stderr says: known DLL codes and DLL names. */
function detectFromText(text) {
  const s = String(text || '').toLowerCase();
  const modules = [];
  for (const m of s.match(/[a-z0-9_.-]{2,64}\.dll/g) || []) {
    if (!modules.includes(m) && modules.length < 24) modules.push(m);
  }
  const codes = [];
  for (const m of s.match(/0x[0-9a-f]{8}/g) || []) {
    if (DLL_CODES[m] && !codes.includes(m)) codes.push(m);
  }
  return { codes, modules };
}

/** Everything an exit tells us, without guessing beyond DLL problems. */
function classifyExit({ code = null, stderr = '', text = '' } = {}) {
  const hex = hexCode(code);
  const detected = detectFromText(`${stderr}\n${text}`);
  const codes = detected.codes.slice();
  if (hex && DLL_CODES[hex] && !codes.includes(hex)) codes.push(hex);
  const runtimeModules = detected.modules.filter((m) => RUNTIME_MODULE.test(m));
  return { codes, modules: detected.modules, runtimeModules, code: hex, known: !!(codes.length || runtimeModules.length) };
}

/** Validates and tidies a catalog. Invalid items are skipped and reported, not fatal. */
function normalizeCatalog(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('The repository did not return a catalog.');
  const schema = Number(raw.schema == null ? SCHEMA : raw.schema);
  if (schema !== SCHEMA) throw new Error(`This catalog uses schema ${raw.schema}; this launcher reads schema ${SCHEMA}.`);
  const warnings = [];
  const seen = new Set();
  const items = [];
  const src = Array.isArray(raw.items) ? raw.items : [];
  for (let i = 0; i < src.length && items.length < MAX_ITEMS; i++) {
    const it = src[i];
    if (!it || typeof it !== 'object') {
      warnings.push(`Item ${i + 1} is not an object.`);
      continue;
    }
    const id = String(it.id || '').trim();
    if (!/^[a-z0-9][a-z0-9._-]{1,63}$/i.test(id)) {
      warnings.push(`Item ${i + 1} has no valid id.`);
      continue;
    }
    if (seen.has(id.toLowerCase())) {
      warnings.push(`Item ${id} is listed twice.`);
      continue;
    }
    const kind = String(it.kind || 'installer').toLowerCase();
    if (!KINDS.has(kind)) {
      warnings.push(`Item ${id} has an unknown kind "${it.kind}".`);
      continue;
    }
    const arch = String(it.arch || 'any').toLowerCase();
    if (!ARCHS.has(arch)) {
      warnings.push(`Item ${id} has an unknown architecture "${it.arch}".`);
      continue;
    }
    const url = typeof it.url === 'string' ? it.url.trim() : '';
    const files = Array.isArray(it.files)
      ? it.files
          .filter((f) => f && typeof f === 'object' && typeof f.name === 'string')
          .slice(0, 32)
          .map((f) => ({
            name: String(f.name).trim(),
            url: String(f.url || '').trim(),
            sha256: /^[a-f0-9]{64}$/i.test(String(f.sha256 || '')) ? String(f.sha256).toLowerCase() : '',
            size: Number(f.size) || 0,
          }))
      : [];
    if (kind === 'installer' && !isAllowedUrl(url)) {
      warnings.push(`Item ${id} needs an https url.`);
      continue;
    }
    if (kind === 'archive' && (!isAllowedUrl(url) || !files.length)) {
      warnings.push(`Item ${id} needs an https url and the files to take from the archive.`);
      continue;
    }
    if (kind === 'dll') {
      const bad = files.find((f) => f.url && !isAllowedUrl(f.url));
      if (bad) {
        warnings.push(`Item ${id} has a file with an address that is not https.`);
        continue;
      }
      if (!isAllowedUrl(url) && !files.some((f) => isAllowedUrl(f.url))) {
        warnings.push(`Item ${id} has nothing to download.`);
        continue;
      }
    }
    const fixes = it.fixes && typeof it.fixes === 'object' ? it.fixes : {};
    const list = (v, cap) => (Array.isArray(v) ? v.map((x) => String(x).trim().toLowerCase()).filter(Boolean).slice(0, cap) : []);
    items.push({
      id,
      name: String(it.name || id).slice(0, 160),
      kind,
      arch,
      version: String(it.version || '').slice(0, 40),
      url,
      files,
      size: Number(it.size) || Number(it.expectedSize) || 0,
      sha256: /^[a-f0-9]{64}$/i.test(String(it.sha256 || '')) ? String(it.sha256).toLowerCase() : '',
      verify: ['sha256', 'authenticode', 'none'].includes(String(it.verify)) ? String(it.verify) : '',
      publisher: String(it.publisher || '').slice(0, 200),
      silentArgs: Array.isArray(it.silentArgs) ? it.silentArgs.map((a) => String(a)).slice(0, 12) : [],
      exitCodes: Array.isArray(it.exitCodes) ? it.exitCodes.map(Number).filter(Number.isFinite) : [],
      provides: list(it.provides, 64),
      fixesCodes: list(fixes.codes, 64),
      fixesModules: list(fixes.modules, 64),
      dest: it.dest === 'runtime' ? 'runtime' : 'game',
      recommended: it.recommended === true,
      homepage: String(it.homepage || '').slice(0, 300),
      note: String(it.note || '').slice(0, 300),
    });
    seen.add(id.toLowerCase());
  }
  if (!items.length) throw new Error('The catalog has no usable items.');
  return {
    catalog: {
      schema: SCHEMA,
      name: String(raw.name || 'Runtime repository').slice(0, 120),
      version: String(raw.version || '').slice(0, 40),
      updated: String(raw.updated || '').slice(0, 40),
      homepage: String(raw.homepage || '').slice(0, 300),
      license: String(raw.license || '').slice(0, 200),
      items,
    },
    warnings,
  };
}

/** Items a crash points at: a named DLL first, then the exit code. */
function matchItems(catalog, detection, arch) {
  const codes = new Set((detection && detection.codes) || []);
  const modules = new Set(((detection && detection.modules) || []).map((m) => String(m).toLowerCase()));
  const byModule = [];
  const byCode = [];
  for (const it of (catalog && catalog.items) || []) {
    if (it.arch !== 'any' && it.arch !== arch) continue;
    const provides = new Set([...it.provides, ...it.fixesModules]);
    if ([...modules].some((m) => provides.has(m) || [...provides].some((p) => m.endsWith(p) || p.endsWith(m)))) byModule.push(it);
    else if (it.fixesCodes.some((c) => codes.has(c))) byCode.push(it);
  }
  return [...byModule, ...byCode];
}

/** PE header -> 'x64' | 'x86' | null. Enough to pick the right redistributable. */
function peArch(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(4096);
    const read = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    if (read < 64 || buf.toString('ascii', 0, 2) !== 'MZ') return null;
    const off = buf.readUInt32LE(0x3c);
    if (off + 6 > read || buf.toString('ascii', off, off + 4) !== 'PE\0\0') return null;
    const machine = buf.readUInt16LE(off + 4);
    return machine === 0x8664 ? 'x64' : machine === 0x14c ? 'x86' : null;
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------- */

/** Quote a path or argument for a single-quoted PowerShell string. */
const psQuote = (s) => String(s).replace(/'/g, "''");

/** Run a hidden PowerShell command and collect its output. */
function powershell(script, timeout = 20000) {
  return new Promise((resolve) => {
    const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(exe, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
    }, timeout);
    child.stdout.on('data', (d) => {
      if (out.length < 256 * 1024) out += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      if (err.length < 32 * 1024) err += d.toString('utf8');
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ ok: false, out, err: String(e.message || e), code: null });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, out, err, code });
    });
  });
}

class RuntimeRepair {
  /**
   * @param {object} o
   * @param {string} o.dataDir
   * @param {{data: object, saveSoon?: Function}} o.settings
   * @param {(channel: string, payload: any) => void} o.send
   * @param {{request: Function, available: Function}} [o.system]
   * @param {import('./library').Library} [o.library]
   * @param {string} [o.version] launcher version, for the User-Agent
   * @param {Function} [o.fetchImpl] for tests
   * @param {Function} [o.openPath] opens a folder (Electron's shell.openPath)
   */
  constructor({ dataDir, settings, send, system = null, library = null, version = '2.0.0', fetchImpl = null, openPath = null }) {
    this.dataDir = dataDir;
    this.settings = settings;
    this.send = send;
    this.system = system;
    this.library = library;
    this.version = version;
    this.fetch = fetchImpl || globalThis.fetch;
    this.openPath = openPath;
    this.root = path.join(dataDir, 'runtime');
    this.cacheDir = path.join(this.root, 'cache');
    this.stageDir = path.join(this.root, 'staged');
    this.catalogFile = path.join(this.root, 'catalog.json');
    this.catalogMeta = path.join(this.root, 'catalog.meta.json');
    this.installedFile = path.join(this.root, 'installed.json');
    this.backupsFile = path.join(this.root, 'backups.json');
    this.logFile = path.join(this.root, 'runtime.log');
    this.current = null; // the job in flight
    this.cancelRequested = false;
    this.state = {
      supported: true,
      enabled: true,
      mode: 'ask',
      phase: 'idle', // idle | resolving | ready | downloading | verifying | confirm | installing | done | error | cancelled
      progress: 0,
      item: null,
      message: '',
      error: null,
      source: null, // builtin | cache | file | remote
      repo: { url: '', name: '', version: '', updated: '', homepage: '', count: 0 },
      items: [],
      installed: [],
      lastCheck: 0,
      lastResult: null,
      detection: null,
      pending: null,
      backups: 0,
      warnings: [],
    };
    this.refresh();
  }

  /* -------------------------------------------------------------- */
  /* Settings and state                                              */

  refresh() {
    const s = this.settings.data;
    this.state.enabled = s.runtimeEnabled !== false;
    this.state.mode = s.runtimeMode === 'auto' ? 'auto' : 'ask';
    this.state.backups = (this.readJson(this.backupsFile, { files: [] }).files || []).filter((f) => f.backup).length;
    this.state.repo.url = String(s.runtimeRepoUrl || '');
    if (!this.state.installed.length) this.state.installed = Object.keys(this.readJson(this.installedFile, { items: {} }).items || {});
  }

  publicState() {
    return { ...this.state, items: this.state.items.map((i) => ({ ...i })) };
  }

  set(patch) {
    Object.assign(this.state, patch);
    this.send('runtime:state', this.publicState());
    return this.publicState();
  }

  notify(patch) {
    this.send('notify', {
      title: patch.title || 'Runtime Libraries',
      body: patch.body || '',
      bodyKey: patch.bodyKey || patch.body || '',
      vars: patch.vars || null,
      icon: patch.icon || 'download',
      kind: 'system',
      error: !!patch.error,
      sound: patch.sound !== false,
    });
  }

  log(line) {
    try {
      fs.mkdirSync(this.root, { recursive: true });
      if (fs.existsSync(this.logFile) && fs.statSync(this.logFile).size > 512 * 1024) fs.renameSync(this.logFile, `${this.logFile}.1`);
      fs.appendFileSync(this.logFile, `${new Date().toISOString()} ${line}\n`);
    } catch {}
  }

  readJson(file, fallback) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return fallback;
    }
  }

  writeJson(file, data) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(data, null, 2));
    } catch (err) {
      this.log(`could not write ${file}: ${err.message}`);
    }
  }

  arch() {
    const want = String(this.settings.data.runtimeArch || 'auto');
    if (want === 'x64' || want === 'x86') return want;
    return process.arch === 'ia32' ? 'x86' : 'x64';
  }

  timeout() {
    const n = Number(this.settings.data.runtimeTimeout) || 0;
    return Math.min(120, Math.max(5, n || DEFAULT_TIMEOUT));
  }

  maxBytes() {
    const mb = Number(this.settings.data.runtimeMaxMB) || 0;
    return Math.min(4096, Math.max(20, mb || 200)) * 1024 * 1024;
  }

  dllCopyAllowed() {
    return this.settings.data.runtimeAllowDllCopy === true;
  }

  /* -------------------------------------------------------------- */
  /* Repository                                                      */

  builtinCatalog() {
    const file = path.join(__dirname, 'runtime-catalog.json');
    const raw = this.readJson(file, null);
    if (!raw) throw new Error('The built-in catalog is missing.');
    const { catalog } = normalizeCatalog(raw);
    return catalog;
  }

  /** The catalog to work from: the configured URL, a cached copy, or the built-in one. */
  async resolveCatalog() {
    const s = this.settings.data;
    const params = parseParams(s.runtimeRepoParams);
    const arch = this.arch();
    const base = String(s.runtimeRepoUrl || '').trim();
    if (!base) return { catalog: this.builtinCatalog(), source: 'builtin', arch, params };
    const ctx = { arch, channel: params.channel || 'stable', version: this.version };
    let url;
    if (isAllowedUrl(base)) url = buildRepoUrl(base, params, ctx);
    else if (/^file:\/\//i.test(base)) url = base;
    else if (path.isAbsolute(base)) url = base;
    else throw new Error('The repository address must start with https:// or be a file on this PC.');
    try {
      const catalog = isAllowedUrl(url) ? await this.fetchCatalog(url) : this.readLocalCatalog(url);
      this.writeJson(this.catalogFile, catalog);
      this.writeJson(this.catalogMeta, { url, at: Date.now() });
      return { catalog, source: isAllowedUrl(url) ? 'remote' : 'file', arch, params };
    } catch (err) {
      const cached = this.readJson(this.catalogFile, null);
      const meta = this.readJson(this.catalogMeta, { at: 0 });
      const fresh = cached && Date.now() - (Number(meta.at) || 0) < CACHE_DAYS * 86400000;
      this.log(`repository ${url} failed: ${err.message}${fresh ? ' (using the cached catalog)' : ' (using the built-in catalog)'}`);
      if (fresh) {
        const { catalog } = normalizeCatalog(cached);
        return { catalog, source: 'cache', arch, params, warning: `The repository could not be reached (${err.message}). Using the catalog saved ${new Date(meta.at).toLocaleDateString()}.` };
      }
      const catalog = this.builtinCatalog();
      return { catalog, source: 'builtin', arch, params, warning: `The repository could not be reached (${err.message}). Using the built-in catalog.` };
    }
  }

  readLocalCatalog(url) {
    const file = url.startsWith('file://') ? decodeURIComponent(new URL(url).pathname.replace(/^\/([A-Za-z]:)/, '$1')) : url;
    const text = fs.readFileSync(file, 'utf8');
    if (text.length > MAX_MANIFEST) throw new Error('The catalog is larger than expected.');
    const { catalog, warnings } = normalizeCatalog(JSON.parse(text));
    if (warnings.length) this.log(`catalog warnings: ${warnings.join(' ')}`);
    return catalog;
  }

  async fetchCatalog(url) {
    const res = await this.fetch(url, {
      headers: { 'User-Agent': `PS5GameLauncher/${this.version}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(this.timeout() * 1000),
      redirect: 'follow',
    });
    if (!res.ok) throw new Error(`The repository answered ${res.status}.`);
    if (Number(res.headers.get('content-length')) > MAX_MANIFEST) throw new Error('The catalog is larger than expected.');
    const text = await res.text();
    if (text.length > MAX_MANIFEST) throw new Error('The catalog is larger than expected.');
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error('The repository did not return JSON.');
    }
    const { catalog, warnings } = normalizeCatalog(json);
    if (warnings.length) this.log(`catalog warnings: ${warnings.join(' ')}`);
    return catalog;
  }

  /** Catalog -> the rows Settings shows, with what is already installed. */
  applyCatalog(catalog, source, warning) {
    const installed = this.readJson(this.installedFile, { items: {} }).items || {};
    this.catalog = catalog;
    this.set({
      source,
      repo: {
        url: String(this.settings.data.runtimeRepoUrl || ''),
        name: catalog.name,
        version: catalog.version,
        updated: catalog.updated,
        homepage: catalog.homepage,
        count: catalog.items.length,
      },
      items: catalog.items.map((it) => ({
        id: it.id,
        name: it.name,
        version: it.version,
        arch: it.arch,
        kind: it.kind,
        status: installed[it.id] ? 'installed' : 'available',
        note: it.note,
      })),
      warnings: warning ? [warning] : [],
      error: null,
      lastCheck: Date.now(),
    });
  }

  /* -------------------------------------------------------------- */
  /* Jobs                                                            */

  /** Run one job at a time; a second request while busy reports the running one. */
  job(name, fn) {
    if (this.current) return this.publicState();
    this.cancelRequested = false;
    this.current = (async () => {
      try {
        await fn();
      } catch (err) {
        const message = String((err && err.message) || err);
        if (this.cancelRequested) {
          this.log(`${name} cancelled`);
          this.set({ phase: 'cancelled', message: '', progress: 0, item: null, error: null, pending: null });
        } else {
          this.log(`${name} failed: ${message}`);
          this.set({ phase: 'error', error: message, message, progress: 0, item: null });
          this.notify({ title: 'Runtime Libraries', bodyKey: 'The runtime repository could not be used: {error}', vars: { error: message }, body: `The runtime repository could not be used: ${message}`, error: true });
        }
      } finally {
        this.current = null;
      }
      return this.publicState();
    })();
    return this.current;
  }

  /** The one-click button: read the repository and show what it offers. */
  async load() {
    return this.job('load', async () => {
      this.set({ phase: 'resolving', progress: 0, item: null, error: null, message: 'Loading the repository…' });
      const r = await this.resolveCatalog();
      this.applyCatalog(r.catalog, r.source, r.warning);
      this.set({ phase: 'ready', message: r.warning || '' });
      this.log(`loaded ${r.catalog.items.length} items from ${r.source}`);
      this.notify({
        title: r.catalog.name,
        body: `${r.catalog.items.length} items ready to install`,
        bodyKey: '{n} items are ready to install.',
        vars: { n: r.catalog.items.length },
        icon: 'check',
      });
    });
  }

  /**
   * Download and install the items a crash points at, or the recommended ones.
   * mode "ask" stops after the downloads and waits for apply().
   */
  async repair({ gameId = null, match = null, ids = null, manual = true, reason = '' } = {}) {
    // The toggle is for the automatic path: a button the user pressed works anyway.
    if (!this.state.enabled && !manual) return this.publicState();
    if (this.current) return this.publicState();
    return this.job('repair', async () => {
      const s = this.settings.data;
      this.set({ phase: 'resolving', progress: 0, error: null, item: null, message: 'Loading the repository…' });
      const r = await this.resolveCatalog();
      this.applyCatalog(r.catalog, r.source, r.warning);
      const game = gameId && this.library ? this.library.find(gameId) : null;
      const arch = game ? this.gameArch(game) || r.arch : r.arch;
      let chosen = ids && ids.length ? r.catalog.items.filter((i) => ids.includes(i.id)) : match ? matchItems(r.catalog, match, arch) : r.catalog.items.filter((i) => i.recommended && (i.arch === 'any' || i.arch === arch));
      if (game && !ids) chosen = chosen.filter((i) => i.arch === 'any' || i.arch === arch);
      chosen = chosen.filter((i) => i.kind !== 'dll' || (game && this.dllCopyAllowed()) || i.dest === 'runtime');
      if (!chosen.length) {
        const message = reason
          ? 'No runtime library in the repository matches this error. Open the repository page to look for it yourself.'
          : 'There is nothing to install from this repository for this PC.';
        this.set({ phase: 'error', error: message, message, progress: 0, lastCheck: Date.now() });
        this.notify({ title: 'Runtime Libraries', body: message, bodyKey: message, icon: 'info', error: true });
        return;
      }
      this.set({ detection: reason ? { reason, gameId, gameName: game ? game.name : '', at: Date.now(), codes: (match && match.codes) || [], modules: (match && match.modules) || [] } : this.state.detection });
      const queued = [];
      const failed = [];
      for (const it of chosen) {
        if (this.cancelRequested) throw new Error('The repair was cancelled.');
        try {
          await this.downloadItem(it);
          queued.push(it);
        } catch (err) {
          this.log(`download ${it.id} failed: ${err.message}`);
          if (err.cancelled) throw err;
          failed.push({ id: it.id, name: it.name, ok: false, error: err.message });
        }
      }
      if (!queued.length) {
        const message = (failed[0] && failed[0].error) || 'Nothing could be downloaded.';
        this.set({ phase: 'error', error: message, message, lastResult: { ok: false, at: Date.now(), items: failed } });
        this.notify({ title: 'Runtime Libraries', body: message, bodyKey: message, icon: 'info', error: true });
        return;
      }
      if (failed.length) this.log(`${failed.length} item(s) could not be downloaded`);
      // Ask mode: the downloads are checked and waiting; the confirm dialog applies them.
      if (!manual && this.state.mode === 'ask') {
        this.set({ phase: 'confirm', pending: { ids: queued.map((i) => i.id), gameId, reason }, progress: 1, message: 'Ready to install' });
        this.notify({
          title: 'Runtime Libraries',
          body: `${queued.length} libraries are ready. Confirm to install them.`,
          bodyKey: '{n} runtime libraries are ready. Confirm to install them.',
          vars: { n: queued.length },
          icon: 'download',
        });
        this.pending = { items: queued, gameId };
        return;
      }
      await this.install(queued, game);
    });
  }

  /**
   * Apply what an "ask" run downloaded. The downloads are checked again, so a
   * confirmation that comes after a restart (or after the cache was cleared)
   * still installs something real.
   */
  async apply() {
    if (!this.pending) {
      const p = this.state.pending;
      if (!p) throw new Error('Nothing is waiting to be installed.');
      const r = await this.resolveCatalog();
      const items = r.catalog.items.filter((i) => p.ids.includes(i.id));
      const game = p.gameId && this.library ? this.library.find(p.gameId) : null;
      this.pending = { items, gameId: p.gameId };
    }
    const { items, gameId } = this.pending;
    this.pending = null;
    const game = gameId && this.library ? this.library.find(gameId) : null;
    if (!items.length) throw new Error('Nothing is waiting to be installed.');
    return this.job('install', async () => {
      for (const it of items) {
        try {
          await this.downloadItem(it);
        } catch (err) {
          this.log(`re-check ${it.id} failed: ${err.message}`);
        }
      }
      await this.install(items, game);
    });
  }

  async install(items, game) {
    this.set({ phase: 'installing', progress: 0, pending: null });
    const results = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (this.cancelRequested) break;
      this.set({ item: it.name, message: `Installing ${it.name}…`, progress: i / items.length });
      try {
        const r = await this.applyItem(it, game);
        results.push({ id: it.id, name: it.name, ok: true, detail: r });
        this.markInstalled(it);
      } catch (err) {
        const message = String((err && err.message) || err);
        this.log(`install ${it.id} failed: ${message}`);
        results.push({ id: it.id, name: it.name, ok: false, error: message });
      }
      this.set({ progress: (i + 1) / items.length });
    }
    if (this.cancelRequested) {
      const result = { ok: false, cancelled: true, at: Date.now(), items: results };
      this.set({ phase: 'cancelled', pending: null, item: null, progress: 0, message: '', error: null, lastResult: result });
      return result;
    }
    const ok = results.filter((r) => r.ok).length;
    const failed = results.filter((r) => !r.ok);
    const result = { ok: failed.length === 0, at: Date.now(), items: results, cancelled: this.cancelRequested };
    this.set({ phase: failed.length ? 'error' : 'done', error: failed.length ? failed[0].error : null, lastResult: result, item: null, progress: 1, pending: null });
    fs.mkdirSync(this.root, { recursive: true });
    this.writeJson(path.join(this.root, 'last-result.json'), result);
    if (ok && !failed.length) {
      this.notify({
        title: 'Runtime Libraries',
        body: `${ok} installed. Start the game again.`,
        bodyKey: '{n} runtime libraries installed. Start the game again.',
        vars: { n: ok },
        icon: 'check',
      });
    } else if (ok) {
      this.notify({
        title: 'Runtime Libraries',
        body: `${ok} installed, ${failed.length} could not be installed.`,
        bodyKey: '{ok} installed, {failed} could not be installed.',
        vars: { ok, failed: failed.length },
        icon: 'info',
        error: true,
      });
    } else {
      this.notify({
        title: 'Runtime Libraries',
        body: failed[0] ? failed[0].error : 'Nothing could be installed.',
        bodyKey: failed[0] ? failed[0].error : 'Nothing could be installed.',
        icon: 'info',
        error: true,
      });
    }
    return result;
  }

  /** The confirm dialog's "later": keep the downloads, drop the request. */
  cancel() {
    this.cancelRequested = true;
    this.pending = null;
    this.set({ phase: 'idle', pending: null, progress: 0, item: null, message: '' });
    return this.publicState();
  }

  /* -------------------------------------------------------------- */
  /* Download and verify                                             */

  cachePath(item, url) {
    const key = crypto.createHash('sha1').update(`${item.id}|${url}`).digest('hex').slice(0, 16);
    const ext = (path.extname(new URL(url).pathname) || '.bin').slice(0, 8);
    return path.join(this.cacheDir, `${item.id}-${key}${ext}`);
  }

  async downloadItem(item) {
    fs.mkdirSync(this.cacheDir, { recursive: true });
    if (item.kind === 'dll' && item.files.length) {
      for (const f of item.files) {
        const url = f.url || item.url;
        if (url) await this.download(url, this.cachePath(item, url), item, f);
        else if (!fs.existsSync(path.join(this.cacheDir, f.name))) throw new Error(`No download address for ${f.name}.`);
      }
      return;
    }
    const dest = this.cachePath(item, item.url);
    await this.download(item.url, dest, item);
  }

  async download(url, dest, item, file = null) {
    if (!isAllowedUrl(url)) throw new Error('Only https downloads are allowed.');
    const expected = (file && file.size) || item.size || 0;
    const max = this.maxBytes();
    if (expected && expected > max) throw new Error(`${path.basename(dest)} is larger than the download limit (${Math.round(max / 1048576)} MB).`);
    const part = `${dest}.part`;
    if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
      // Already downloaded: check it again rather than fetching it twice.
      try {
        await this.verify(dest, item, item.kind, file);
        return dest;
      } catch {
        fs.rmSync(dest, { force: true });
      }
    }
    this.set({ phase: 'downloading', item: item.name, message: `Downloading ${item.name}…`, progress: 0 });
    const ctrl = new AbortController();
    let idle = setTimeout(() => ctrl.abort(), IDLE_DOWNLOAD_TIMEOUT);
    const reset = () => {
      clearTimeout(idle);
      idle = setTimeout(() => ctrl.abort(), IDLE_DOWNLOAD_TIMEOUT);
    };
    try {
      const res = await this.fetch(url, {
        headers: { 'User-Agent': `PS5GameLauncher/${this.version}` },
        signal: ctrl.signal,
        redirect: 'follow',
      });
      if (!res.ok) throw new Error(`The download failed (${res.status}).`);
      if (!res.body) throw new Error('The download had no content.');
      const total = Number(res.headers.get('content-length')) || expected || 0;
      if (total > max) throw new Error(`${path.basename(dest)} is larger than the download limit (${Math.round(max / 1048576)} MB).`);
      const out = fs.createWriteStream(part);
      let done = 0;
      let shown = 0;
      for await (const chunk of res.body) {
        reset();
        if (this.cancelRequested) {
          ctrl.abort();
          const err = new Error('The download was cancelled.');
          err.cancelled = true;
          throw err;
        }
        if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
        done += chunk.length;
        if (done > max) {
          ctrl.abort();
          throw new Error('The download is larger than the limit.');
        }
        const p = total ? done / total : 0;
        if (p - shown >= 0.02 || (total && done === total)) {
          shown = p;
          this.set({ progress: Math.min(0.99, p), message: `Downloading ${item.name}… ${Math.round(p * 100)}%` });
        }
      }
      await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
      if (!done) throw new Error('The download was empty.');
      fs.renameSync(part, dest);
      this.log(`downloaded ${url} -> ${dest} (${done} bytes)`);
      await this.verify(dest, item, item.kind, file);
      return dest;
    } catch (err) {
      clearTimeout(idle);
      try {
        fs.rmSync(part, { force: true });
      } catch {}
      if (err.name === 'AbortError' || err.name === 'TimeoutError') {
        const e = new Error('The download timed out.');
        e.cancelled = this.cancelRequested;
        throw e;
      }
      throw err;
    } finally {
      clearTimeout(idle);
    }
  }

  async hash(file, algo) {
    return new Promise((resolve, reject) => {
      const h = crypto.createHash(algo);
      const s = fs.createReadStream(file);
      s.on('data', (d) => h.update(d));
      s.on('error', reject);
      s.on('end', () => resolve(h.digest('hex')));
    });
  }

  /** A download must match its hash, or be signed by the publisher the catalog names. */
  async verify(file, item, kind, inner = null) {
    const want = (inner && inner.sha256) || item.sha256;
    if (want) {
      this.set({ phase: 'verifying', message: `Checking ${item.name}…` });
      const got = await this.hash(file, 'sha256');
      if (got !== want) {
        fs.rmSync(file, { force: true });
        throw new Error(`${item.name} does not match the checksum in the repository.`);
      }
      return 'sha256';
    }
    if (item.verify === 'none' || inner) return 'none';
    const mode = item.verify || (kind === 'installer' ? 'authenticode' : 'none');
    if (mode !== 'authenticode') return 'none';
    this.set({ phase: 'verifying', message: `Checking the signature of ${item.name}…` });
    const sig = await this.signature(file);
    if (!sig || sig.status !== 'Valid') {
      fs.rmSync(file, { force: true });
      throw new Error(`${item.name} is not signed by a trusted publisher (${(sig && sig.status) || 'no signature'}).`);
    }
    if (item.publisher && !String(sig.subject).toLowerCase().includes(item.publisher.toLowerCase())) {
      fs.rmSync(file, { force: true });
      throw new Error(`${item.name} is signed by ${sig.subject || 'someone else'}, not ${item.publisher}.`);
    }
    return 'authenticode';
  }

  async signature(file) {
    const script = `$s = Get-AuthenticodeSignature -LiteralPath '${psQuote(file)}'; if ($s) { @{ status = $s.Status.ToString(); subject = \"$($s.SignerCertificate.Subject)\" } | ConvertTo-Json -Compress }`;
    const r = await powershell(script, 15000);
    if (!r.ok) return null;
    try {
      return JSON.parse(r.out.trim());
    } catch {
      return null;
    }
  }

  /* -------------------------------------------------------------- */
  /* Install                                                         */

  async applyItem(item, game) {
    if (item.kind === 'installer') {
      const file = this.cachePath(item, item.url);
      if (!fs.existsSync(file)) throw new Error('The installer was not downloaded.');
      return this.runInstaller(file, item);
    }
    if (item.kind === 'archive') {
      return this.installArchive(item, game);
    }
    return this.installDlls(item, game);
  }

  async runInstaller(file, item) {
    const args = item.silentArgs.length ? item.silentArgs : ['/install', '/quiet', '/norestart'];
    const argList = args.map((a) => `'${psQuote(a)}'`).join(', ');
    // The installer's own manifest decides whether Windows shows UAC; -Verb
    // RunAs makes it explicit, and -Wait gives the launcher its exit code.
    // 1223 (the user closed the prompt) is reported as a cancellation.
    const script = `try { $p = Start-Process -FilePath '${psQuote(file)}' -ArgumentList ${argList} -Verb RunAs -PassThru -Wait -ErrorAction Stop; exit $p.ExitCode } catch { $c = $_.Exception.NativeErrorCode; if ($c -eq 1223 -or $_.Exception.Message -match 'cancel') { exit 1223 }; Write-Error $_; exit 1 }`;
    this.set({ phase: 'installing', message: `Installing ${item.name}…` });
    this.log(`installer ${item.id}: ${path.basename(file)} ${args.join(' ')}`);
    const r = await powershell(script, MAX_INSTALL_MS);
    if (r.code === 0) return 'installed';
    if (r.code === 3010) return 'installed (restart needed)';
    if (r.code === 1223 || /canceled by the user|cancelled by the user/i.test(r.err)) {
      const err = new Error('The install was cancelled at the Windows prompt.');
      err.cancelled = true;
      throw err;
    }
    const accepted = item.exitCodes.length ? item.exitCodes : [0, 1638, 3010];
    if (accepted.includes(r.code)) return 'installed';
    if (/0x8007/i.test(r.err) && /elevation/i.test(r.err)) throw new Error('Windows would not allow the installer to run. Allow it when Windows asks, or install it yourself from the repository page.');
    throw new Error(`${item.name} finished with code ${r.code == null ? 'unknown' : r.code}.`);
  }

  /** Where a game's DLLs would go: its own folder (or the remembered direct target's). */
  gameDirs(game) {
    const dirs = [];
    const add = (d) => {
      if (d && !dirs.includes(d)) dirs.push(d);
    };
    if (game) {
      if (game.installDir) add(game.installDir);
      if (game.direct && game.direct.cwd) add(game.direct.cwd);
      if (game.direct && game.direct.target) add(path.dirname(game.direct.target));
      if (game.exe) add(path.dirname(game.exe));
      if (game.launch && game.launch.type === 'exe' && game.launch.target) add(path.dirname(game.launch.target));
      for (const d of game.altDirs || []) add(d);
    }
    return dirs.filter((d) => {
      try {
        return fs.statSync(d).isDirectory();
      } catch {
        return false;
      }
    });
  }

  gameArch(game) {
    const dirs = this.gameDirs(game);
    const exes = [];
    if (game && game.exe) exes.push(game.exe);
    if (game && game.direct && game.direct.target) exes.push(game.direct.target);
    if (game && game.launch && game.launch.type === 'exe') exes.push(game.launch.target);
    for (const e of exes) {
      const a = e && fs.existsSync(e) ? peArch(e) : null;
      if (a) return a;
    }
    // A 32-bit game sits in a folder with other 32-bit exes: look at the first one.
    for (const d of dirs.slice(0, 1)) {
      try {
        const names = fs.readdirSync(d).filter((n) => /\.exe$/i.test(n)).slice(0, 6);
        for (const n of names) {
          const a = peArch(path.join(d, n));
          if (a) return a;
        }
      } catch {}
    }
    return null;
  }

  async installDlls(item, game) {
    if (!game) throw new Error('A game is needed to place DLL files.');
    if (!this.dllCopyAllowed()) throw new Error('DLL files from the repository are turned off in Settings.');
    const dirs = this.gameDirs(game);
    if (!dirs.length) throw new Error("The game's folder could not be found.");
    const written = [];
    for (const f of item.files) {
      const name = path.basename(f.name);
      if (!/\.dll$/i.test(name)) continue;
      const src = fs.existsSync(this.cachePath(item, f.url || item.url)) ? this.cachePath(item, f.url || item.url) : path.join(this.cacheDir, name);
      if (!fs.existsSync(src)) throw new Error(`${name} was not downloaded.`);
      let targetDir = null;
      for (const d of dirs) {
        try {
          fs.accessSync(d, fs.constants.W_OK);
          targetDir = d;
          break;
        } catch {}
      }
      if (!targetDir) throw new Error(`No writable game folder for ${name}.`);
      const target = path.join(targetDir, name);
      const backup = await this.backupFile(target, item.id);
      fs.copyFileSync(src, target);
      written.push({ file: target, backup, item: item.id, at: Date.now(), created: !backup });
      this.log(`copied ${name} -> ${target}${backup ? ` (backed up to ${backup})` : ''}`);
    }
    if (!written.length) throw new Error('The item has no DLL files to place.');
    const all = this.readJson(this.backupsFile, { files: [] });
    all.files.push(...written);
    this.writeJson(this.backupsFile, all);
    this.set({ backups: all.files.filter((f) => f.backup).length });
    return `${written.length} file${written.length === 1 ? '' : 's'} placed`;
  }

  async backupFile(target, itemId) {
    if (!fs.existsSync(target)) return null;
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const backup = `${target}.ps5l-backup-${stamp}`;
    try {
      fs.copyFileSync(target, backup);
      return backup;
    } catch (err) {
      this.log(`could not back up ${target}: ${err.message}`);
      throw new Error(`The existing ${path.basename(target)} could not be backed up, so nothing was replaced.`);
    }
  }

  async installArchive(item, game) {
    const file = this.cachePath(item, item.url);
    if (!fs.existsSync(file)) throw new Error('The archive was not downloaded.');
    const out = path.join(this.stageDir, item.id);
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
    this.set({ phase: 'installing', message: `Unpacking ${item.name}…` });
    const ext = path.extname(file).toLowerCase();
    const script = ext === '.zip' ? `Expand-Archive -LiteralPath '${psQuote(file)}' -DestinationPath '${psQuote(out)}' -Force` : `tar -xf '${psQuote(file)}' -C '${psQuote(out)}'`;
    const r = await powershell(script, 120000);
    if (!r.ok) throw new Error(`${item.name} could not be unpacked.`);
    const entries = [];
    const walk = (d, depth) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory() && depth < 4) walk(p, depth + 1);
        else if (e.isFile()) entries.push(p);
      }
    };
    walk(out, 0);
    const picked = [];
    for (const f of item.files) {
      const want = f.name.replace(/\\/g, '/').toLowerCase();
      const hit = entries.find((p) => {
        const rel = path.relative(out, p).replace(/\\/g, '/').toLowerCase();
        return rel === want || rel.endsWith(`/${want}`) || path.basename(p).toLowerCase() === path.basename(want);
      });
      if (!hit) continue;
      if (f.sha256) {
        const got = await this.hash(hit, 'sha256');
        if (got !== f.sha256) throw new Error(`${path.basename(hit)} does not match the checksum in the repository.`);
      }
      picked.push({ name: path.basename(hit), src: hit });
    }
    if (!picked.length) throw new Error('None of the files in the archive matched the catalog.');
    if (item.dest === 'runtime' || !game || !this.dllCopyAllowed()) {
      const dir = path.join(this.root, 'dlls', item.id);
      fs.mkdirSync(dir, { recursive: true });
      for (const p of picked) fs.copyFileSync(p.src, path.join(dir, p.name));
      return `${picked.length} file${picked.length === 1 ? '' : 's'} saved to the runtime folder`;
    }
    const dirs = this.gameDirs(game);
    if (!dirs.length) throw new Error("The game's folder could not be found.");
    const written = [];
    for (const p of picked) {
      const target = path.join(dirs[0], p.name);
      const backup = await this.backupFile(target, item.id);
      fs.copyFileSync(p.src, target);
      written.push({ file: target, backup, item: item.id, at: Date.now(), created: !backup });
    }
    const all = this.readJson(this.backupsFile, { files: [] });
    all.files.push(...written);
    this.writeJson(this.backupsFile, all);
    this.set({ backups: all.files.filter((f) => f.backup).length });
    return `${written.length} file${written.length === 1 ? '' : 's'} placed`;
  }

  markInstalled(item) {
    const data = this.readJson(this.installedFile, { items: {} });
    data.items[item.id] = { version: item.version || '', at: Date.now() };
    this.writeJson(this.installedFile, data);
    this.state.installed = Object.keys(data.items);
    this.state.items = this.state.items.map((i) => (i.id === item.id ? { ...i, status: 'installed' } : i));
    this.set({ installed: this.state.installed });
  }

  /**
   * Put every file the launcher wrote back: a replaced DLL from its backup,
   * a DLL the launcher added is removed. The newest backup of a file wins;
   * older ones are dropped with it.
   */
  async rollback() {
    return this.job('rollback', async () => {
      const data = this.readJson(this.backupsFile, { files: [] });
      const files = Array.isArray(data.files) ? data.files : [];
      if (!files.length) throw new Error('There are no backed-up files to restore.');
      const seen = new Set();
      const items = new Set();
      let restored = 0;
      let removed = 0;
      const kept = [];
      for (const entry of files.slice().reverse()) {
        if (this.cancelRequested) break;
        const key = String(entry.file).toLowerCase();
        if (seen.has(key)) continue; // an older copy of the same file is not put back over a newer one
        seen.add(key);
        try {
          if (entry.backup) {
            if (!fs.existsSync(entry.backup)) throw new Error('The backup is gone.');
            fs.copyFileSync(entry.backup, entry.file);
            fs.rmSync(entry.backup, { force: true });
            restored++;
          } else if (entry.created && fs.existsSync(entry.file)) {
            fs.rmSync(entry.file, { force: true });
            removed++;
          }
          if (entry.item) items.add(entry.item);
        } catch (err) {
          this.log(`rollback ${entry.file} failed: ${err.message}`);
          kept.push(entry);
        }
      }
      // Those items are no longer in place: forget them in the installed list.
      const installed = this.readJson(this.installedFile, { items: {} });
      for (const id of items) delete installed.items[id];
      this.writeJson(this.installedFile, installed);
      this.writeJson(this.backupsFile, { files: kept.reverse() });
      const count = restored + removed;
      this.set({
        backups: kept.filter((f) => f.backup).length,
        installed: Object.keys(installed.items),
        phase: 'done',
        lastResult: { ok: true, at: Date.now(), restored, removed, items: [] },
      });
      this.notify({ title: 'Runtime Libraries', body: `${count} files restored.`, bodyKey: '{n} files restored.', vars: { n: count }, icon: 'check' });
      return this.publicState();
    });
  }

  /* -------------------------------------------------------------- */
  /* Crash detection                                                 */

  /**
   * A game the launcher started has just ended: its exit code (and stderr)
   * say whether a DLL was missing. For store launches there is no exit code,
   * so Windows' own crash record is read instead (Application Error, 1000).
   */
  onGameExit(game, info = {}) {
    if (!this.state.enabled || !game) return;
    const s = this.settings.data;
    const minutes = Number(info.minutes) || 0;
    const classified = classifyExit({ code: info.code, stderr: info.stderr || '' });
    if (classified.known) {
      this.trigger(game, classified, info.reason || `exit code ${classified.code || classified.codes[0]}`);
      return;
    }
    if (minutes <= 2 && s.runtimeCrashScan !== false && info.eventLog !== false) {
      this.inspectCrash(game).then((found) => {
        if (found && found.known) this.trigger(game, found, 'Windows crash record');
      }).catch(() => {});
    }
  }

  trigger(game, classified, source) {
    // One repair per game per ten minutes: the same crash arrives from the
    // exit code, the process monitor and the crash record.
    this.lastTrigger = this.lastTrigger || new Map();
    const at = this.lastTrigger.get(game.id) || 0;
    if (Date.now() - at < 10 * 60 * 1000) return;
    this.lastTrigger.set(game.id, Date.now());
    this.log(`detected ${classified.code || classified.codes.join(',') || classified.modules.slice(0, 2).join(',')} for ${game.name} (${source})`);
    this.notify({
      title: game.name,
      body: 'A missing runtime library stopped it. Looking for it in the repository…',
      bodyKey: 'A missing runtime library stopped it. Looking for it in the repository…',
      icon: 'refresh',
    });
    this.repair({ gameId: game.id, match: classified, manual: false, reason: classified.code || classified.codes[0] || source }).catch((err) => this.log(`auto repair failed: ${err.message}`));
  }

  /** The newest Windows "Application Error" for a game, read by its DLL names and code. */
  async inspectCrash(game) {
    const since = 10; // minutes
    const script = [
      `$since=(Get-Date).AddMinutes(-${since});`,
      `$ev=Get-WinEvent -FilterHashtable @{LogName='Application';StartTime=$since;Id=1000} -ErrorAction SilentlyContinue -MaxEvents 12;`,
      `foreach($e in $ev){ $p=@($e.Properties); "$($e.TimeCreated.ToString('o'))\`t$($p[0].Value)\`t$($p[3].Value)\`t$($p[6].Value)\`t$($p[10].Value)" }`,
    ].join(' ');
    const r = await powershell(script, 15000);
    if (!r.ok || !r.out.trim()) return { known: false, codes: [], modules: [] };
    const dirs = this.gameDirs(game).map((d) => d.toLowerCase());
    const names = [game.exe, game.direct && game.direct.target, game.launch && game.launch.target]
      .filter(Boolean)
      .map((p) => path.basename(String(p)).toLowerCase());
    for (const line of r.out.split(/\r?\n/)) {
      const [time, app, module, code, appPath] = line.split('\t');
      if (!app) continue;
      const lowerApp = String(app).toLowerCase();
      const lowerPath = String(appPath || '').toLowerCase();
      const mine = names.includes(lowerApp) || dirs.some((d) => lowerPath.startsWith(d));
      if (!mine) continue;
      const classified = classifyExit({ code: /^[0-9a-f]{8}$/i.test(code || '') ? parseInt(code, 16) : null, text: `${module} ${code}` });
      if (!classified.modules.length && module && /\.dll$/i.test(module)) classified.modules.push(String(module).toLowerCase());
      if (classified.modules.length || classified.codes.length) {
        classified.known = true;
        classified.at = time;
        return classified;
      }
    }
    return { known: false, codes: [], modules: [] };
  }

  /** Settings' "Check the Last Crash": the same inspection, but always run. */
  async check(gameId) {
    const game = gameId && this.library ? this.library.find(gameId) : null;
    if (!game) throw new Error('Pick a game first.');
    const found = await this.inspectCrash(game);
    if (!found.known) return { found: false };
    this.trigger(game, found, 'manual check');
    return { found: true, codes: found.codes, modules: found.modules };
  }

  async openDir() {
    fs.mkdirSync(this.root, { recursive: true });
    if (this.openPath) return this.openPath(this.root);
    return this.root;
  }
}

module.exports = {
  RuntimeRepair,
  parseParams,
  buildRepoUrl,
  hexCode,
  classifyExit,
  detectFromText,
  normalizeCatalog,
  matchItems,
  peArch,
  DLL_CODES,
};

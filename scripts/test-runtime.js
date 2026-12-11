// Tests for the runtime library repair (main/runtime.js): the catalog format,
// error detection, download + SHA-256 check, backup and rollback, the
// confirmation flow, and the repository fallbacks.
//
//   node scripts/test-runtime.js           unit + local server, no network
//   node scripts/test-runtime.js --live    also downloads a real installer
//                                         (~295 KB) and checks its signature
//
// Everything it writes goes to a folder under the system temp directory and is
// removed at the end. No game is touched and no installer is run.

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const assert = require('assert');
const { RuntimeRepair, parseParams, buildRepoUrl, hexCode, classifyExit, normalizeCatalog, matchItems, peArch } = require('../main/runtime');

const LIVE = process.argv.includes('--live');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ps5l-runtime-'));
const DATA = path.join(ROOT, 'data');
const GAME = path.join(ROOT, 'game');
fs.mkdirSync(DATA);
fs.mkdirSync(GAME);

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const DLL_OLD = Buffer.from('old dll contents');
const DLL_NEW = Buffer.from('new dll contents for the runtime test');

// A real 64-bit PE, so the architecture pick has something to read.
const notepad = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'notepad.exe');
if (fs.existsSync(notepad)) fs.copyFileSync(notepad, path.join(GAME, 'game.exe'));

const SAMPLE = {
  schema: 1,
  name: 'Sample',
  items: [
    {
      id: 'vcredist-x64',
      name: 'VC++ x64',
      kind: 'installer',
      arch: 'x64',
      url: 'https://aka.ms/vs/17/release/vc_redist.x64.exe',
      publisher: 'Microsoft Corporation',
      provides: ['msvcp140.dll', 'vcruntime140.dll'],
      fixes: { codes: ['0xc0000135', '0xc000007b'], modules: ['msvcp140.dll'] },
      recommended: true,
    },
    {
      id: 'vcredist-x86',
      name: 'VC++ x86',
      kind: 'installer',
      arch: 'x86',
      url: 'https://aka.ms/vs/17/release/vc_redist.x86.exe',
      provides: ['msvcp140.dll'],
      fixes: { codes: ['0xc0000135'] },
    },
    { id: 'insecure', name: 'Insecure', kind: 'installer', url: 'http://example.com/setup.exe' },
  ],
};

let port = 0;
const server = http.createServer((req, res) => {
  if (req.url.startsWith('/catalog.json')) {
    const body = JSON.stringify({
      schema: 1,
      name: 'Test Repository',
      version: '1.0.0',
      updated: '2026-12-10',
      items: [
        {
          id: 'test-dll',
          name: 'Test DLL',
          kind: 'dll',
          arch: 'x64',
          version: '1',
          files: [{ name: 'testdll.dll', url: `http://127.0.0.1:${port}/bin/testdll.dll`, sha256: sha(DLL_NEW) }],
          provides: ['testdll.dll'],
          fixes: { modules: ['testdll.dll'] },
        },
        {
          id: 'bad-checksum',
          name: 'Bad Checksum',
          kind: 'dll',
          arch: 'x64',
          files: [{ name: 'bad.dll', url: `http://127.0.0.1:${port}/bin/bad.dll`, sha256: 'a'.repeat(64) }],
        },
        { id: 'insecure', name: 'Insecure item', kind: 'installer', url: 'http://example.com/setup.exe' },
      ],
    });
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
    return res.end(body);
  }
  if (req.url === '/bin/testdll.dll') {
    res.writeHead(200, { 'content-length': DLL_NEW.length });
    return res.end(DLL_NEW);
  }
  if (req.url === '/bin/bad.dll') {
    res.writeHead(200, { 'content-length': 5 });
    return res.end('wrong');
  }
  res.writeHead(404);
  res.end('no');
});

function settingsFor(url) {
  return {
    data: {
      runtimeEnabled: true,
      runtimeMode: 'ask',
      runtimeRepoUrl: url,
      runtimeRepoParams: 'arch=x64&channel=stable',
      runtimeArch: 'auto',
      runtimeMaxMB: 200,
      runtimeTimeout: 10,
      runtimeAllowDllCopy: true,
      runtimeCrashScan: false,
    },
  };
}

async function main() {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;

  /* ---- helpers ---- */
  assert.deepStrictEqual(parseParams('arch=auto&channel=stable'), { arch: 'auto', channel: 'stable' });
  assert.deepStrictEqual(parseParams('{"arch":"x86","n":3}'), { arch: 'x86', n: '3' });
  assert.deepStrictEqual(parseParams('bad key=1'), {});
  assert.strictEqual(buildRepoUrl('https://x/{arch}/c.json?channel={channel}', {}, { arch: 'x64', channel: 'beta' }), 'https://x/x64/c.json?channel=beta');
  assert.strictEqual(buildRepoUrl('https://x/c.json', { arch: 'x64', append: '1' }, {}), 'https://x/c.json?arch=x64');
  assert.strictEqual(hexCode(3221225781), '0xc0000135');
  assert.strictEqual(hexCode(-1073741515), '0xc0000135');
  assert.strictEqual(hexCode(null), null);
  assert.ok(classifyExit({ code: 3221225781, stderr: 'msvcp140.dll was not found' }).known);
  assert.ok(!classifyExit({ code: 0, stderr: 'all good' }).known);
  assert.ok(!classifyExit({ stderr: 'd3d11.dll failed to create a device' }).known, 'not a missing runtime library');
  if (fs.existsSync(notepad)) assert.strictEqual(peArch(path.join(GAME, 'game.exe')), 'x64');

  const norm = normalizeCatalog(SAMPLE);
  assert.strictEqual(norm.catalog.items.length, 2, 'the http item is dropped');
  assert.ok(norm.warnings.some((w) => /insecure/.test(w)));
  assert.throws(() => normalizeCatalog({ schema: 2, items: [] }), /schema/);
  assert.throws(() => normalizeCatalog({ schema: 1, items: [] }), /no usable items/);
  assert.strictEqual(matchItems(norm.catalog, { codes: ['0xc000007b'], modules: ['msvcp140.dll'] }, 'x64')[0].id, 'vcredist-x64');

  /* ---- the module ---- */
  const settings = settingsFor(`http://127.0.0.1:${port}/catalog.json`);
  const sent = [];
  const rt = new RuntimeRepair({
    dataDir: DATA,
    settings,
    send: (channel, payload) => sent.push({ channel, payload }),
    version: '2.0.0',
    library: { find: (id) => (id === 'g1' ? { id: 'g1', name: 'Test Game', installDir: GAME } : null) },
  });

  const loaded = await rt.load();
  assert.strictEqual(loaded.phase, 'ready');
  assert.strictEqual(loaded.source, 'remote');
  assert.strictEqual(loaded.repo.count, 2);
  console.log('load             ', loaded.repo.name, loaded.repo.count, 'items');

  // A replaced DLL is backed up, and a rollback puts it back.
  fs.writeFileSync(path.join(GAME, 'testdll.dll'), DLL_OLD);
  const repaired = await rt.repair({ gameId: 'g1', match: { codes: [], modules: ['testdll.dll'] }, manual: true });
  assert.strictEqual(repaired.phase, 'done', JSON.stringify(repaired.lastResult));
  assert.deepStrictEqual(fs.readFileSync(path.join(GAME, 'testdll.dll')), DLL_NEW);
  assert.strictEqual(repaired.backups, 1);
  assert.strictEqual(repaired.installed.length, 1);
  await rt.rollback();
  assert.deepStrictEqual(fs.readFileSync(path.join(GAME, 'testdll.dll')), DLL_OLD);
  assert.strictEqual(rt.publicState().backups, 0);
  console.log('repair + rollback replaced DLL restored');

  // A DLL the launcher added is removed by a rollback.
  fs.rmSync(path.join(GAME, 'testdll.dll'));
  const fresh = await rt.repair({ gameId: 'g1', match: { codes: [], modules: ['testdll.dll'] }, manual: true });
  assert.strictEqual(fresh.phase, 'done');
  assert.strictEqual(fresh.backups, 0);
  await rt.rollback();
  assert.ok(!fs.existsSync(path.join(GAME, 'testdll.dll')), 'the added DLL is gone');
  console.log('rollback         added DLL removed');

  // A checksum mismatch is refused and the file is deleted.
  const bad = await rt.repair({ gameId: 'g1', ids: ['bad-checksum'], manual: true });
  assert.strictEqual(bad.phase, 'error');
  assert.ok(/checksum/i.test(bad.error));
  const cache = path.join(DATA, 'runtime', 'cache');
  assert.ok(!fs.existsSync(cache) || !fs.readdirSync(cache).some((n) => n.startsWith('bad-checksum')));
  console.log('checksum         ', bad.error);

  // ask mode: download, wait for the dialog, then apply.
  const asked = await rt.repair({ gameId: 'g1', match: { codes: [], modules: ['testdll.dll'] }, manual: false });
  assert.strictEqual(asked.phase, 'confirm');
  assert.deepStrictEqual(asked.pending.ids, ['test-dll']);
  assert.strictEqual((await rt.apply()).phase, 'done');
  console.log('ask mode         confirm -> apply');

  // A repository that is down falls back to the last copy, then the built-in one.
  settings.data.runtimeRepoUrl = 'http://127.0.0.1:1/catalog.json';
  rt.refresh();
  const cached = await rt.resolveCatalog();
  assert.strictEqual(cached.source, 'cache');
  assert.ok(/could not be reached/.test(cached.warning));
  fs.writeFileSync(path.join(DATA, 'runtime', 'catalog.meta.json'), JSON.stringify({ url: 'x', at: 0 }));
  const builtin = await rt.resolveCatalog();
  assert.strictEqual(builtin.source, 'builtin');
  assert.strictEqual(builtin.catalog.items.length, 3);
  console.log('fallback         cache -> built-in');

  // Cancelling a job ends it as cancelled, not as an error.
  await rt.job('cancel-test', async () => {
    rt.cancelRequested = true;
    throw new Error('stopped');
  });
  assert.strictEqual(rt.publicState().phase, 'cancelled');

  // Only a DLL exit starts the repair path.
  let triggered = null;
  rt.trigger = (game, classified) => (triggered = { game: game.id, classified });
  rt.onGameExit({ id: 'g1', name: 'Test Game' }, { minutes: 0, code: 3221225781 });
  assert.ok(triggered && triggered.classified.codes.includes('0xc0000135'));
  triggered = null;
  rt.onGameExit({ id: 'g1', name: 'Test Game' }, { minutes: 12, code: 0 });
  assert.strictEqual(triggered, null);
  console.log('detection        DLL exit triggers, a normal exit does not');

  /* ---- optional: a real download ---- */
  if (LIVE) {
    const live = new RuntimeRepair({ dataDir: path.join(ROOT, 'live'), settings: settingsFor(''), send: () => {}, version: '2.0.0' });
    const r = await live.resolveCatalog();
    const item = r.catalog.items.find((i) => i.id === 'directx-enduser');
    assert.ok(item, 'the built-in catalog has the DirectX runtime');
    await live.downloadItem(item);
    const file = live.cachePath(item, item.url);
    assert.ok(fs.statSync(file).size > 100000);
    assert.strictEqual(await live.verify(file, item, 'installer'), 'authenticode');
    // The same file refused when the catalog names another publisher.
    const copy = path.join(ROOT, 'live', 'signed-copy.exe');
    fs.copyFileSync(file, copy);
    await assert.rejects(() => live.verify(copy, { ...item, publisher: 'Someone Else Ltd' }, 'installer'), /signed by/i);
    console.log('live download    ', fs.statSync(file).size, 'bytes, signature valid, wrong publisher refused');
  }

  console.log('\nALL TESTS PASSED');
  server.close();
  fs.rmSync(ROOT, { recursive: true, force: true });
}

main().catch((err) => {
  console.error('FAILED:', err);
  server.close();
  try {
    fs.rmSync(ROOT, { recursive: true, force: true });
  } catch {}
  process.exit(1);
});

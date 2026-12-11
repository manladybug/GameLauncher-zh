# Runtime libraries (missing DLL repair)

Games that stop at launch almost always miss something Windows does not ship:
a Visual C++ runtime, the DirectX 9 libraries, or a DLL an older game loads by
name. The launcher can fetch those from a **repository** — a JSON catalog of
free packages — and install them, either on demand or automatically when a
game's error says which DLL is missing.

The catalog is data, not code: point the launcher at your own HTTPS catalog and
it will use that instead of the one it ships with.

## Where the buttons are

| Entry | What it does |
| --- | --- |
| **Settings › Runtime Libraries › Load Repository Now** | Reads the catalog (remote, a file, or the built-in one) and lists its items. One click; safe to repeat. |
| **Settings › Runtime Libraries › Repair Missing Libraries** | Installs the packages the catalog marks `recommended` for this PC's architecture (by default the Visual C++ Redistributable and the DirectX runtime). Asks once before downloading. |
| **Game Options (… / Options button) › Repair Runtime Libraries** | Same repair, with the game's architecture read from its `.exe`, so a 32-bit game gets the 32-bit package. |
| **A notification, after a crash** | The automatic path: the launcher detected a missing-DLL error, downloaded the matching item, and asks to install it (mode `ask`, the default) — or installs it at once (mode `auto`). |
| **Settings › Runtime Libraries › Restore Backed-up DLLs** | Puts back every DLL the launcher replaced and removes the ones it added. |

Nothing is installed while a game is running: the job starts after the game has
exited, and the launcher keeps working while it runs.

## States and what they show

`Settings › Runtime Libraries` shows the state as a row value, and a toast
appears when the state is worth reporting.

| Phase | Row / toast |
| --- | --- |
| `idle` | Idle |
| `resolving` | Reading the repository… |
| `ready` | Repository loaded · *N* items ready |
| `downloading` | Downloading *name*… *n*% (one item at a time) |
| `verifying` | Checking the download / Checking the signature of *name*… |
| `confirm` | *N* ready to install — a dialog lists them; **Install** or cancel |
| `installing` | Installing *name*… (a UAC prompt may appear) |
| `done` | *N* installed. Start the game again. / *N* files restored. |
| `error` | The reason (unreachable repository, checksum mismatch, publisher mismatch, installer exit code) |
| `cancelled` | Cancelled — downloads stay in the cache for the next try |

The current error is kept in `runtime/last-result.json`, every step in
`runtime/runtime.log`.

## When an error triggers a repair

Detection runs after a game ends, never during launch, and never blocks the
launcher.

| Signal | What is looked for |
| --- | --- |
| Exit code of a game started directly | `0xc0000135` (DLL not found), `0xc000007b` (bad image / 32–64-bit mix-up), `0xc0000142` (DLL init failed), `0xc0000139` (entry point missing), `0xc000012f` (invalid image) |
| The game's stderr (last 8 KB, kept from a direct launch) | Names of runtime DLLs: `msvcp140.dll`, `vcruntime140.dll`, `vcruntime140_1.dll`, `concrt140.dll`, `mfc140u.dll`, `vcomp140.dll`, `ucrtbase.dll`, `api-ms-win-*.dll`, `d3dx9_*.dll`, `d3dx10/11_*.dll`, `d3dcompiler_*.dll`, `xinput1_3.dll`, `xaudio2_7.dll`, `x3daudio1_7.dll` |
| Windows' Application Error record (Event ID 1000) | For games started through Steam, Epic or Xbox there is no exit code: within 2 minutes of a short session, the newest 1000 event whose application is the game (or under its folder) is read; its faulting module (property 3) and exception code (property 6) are used. Off with **Read Windows Crash Records**. |

Only DLLs a redistributable can supply count. A game that logs `d3d11.dll`
because a graphics feature is unsupported does **not** start a download.

A direct start goes through the native helper: its `launch` command takes
`watch` and `tag`, and the helper emits `{ event: "exit", pid, code, tag }` the
moment the process ends — before the game monitor's next three-second tick — so
a game that dies in the first second still reports its code. `tag` is the game
id, which is how the exit is routed without a race. The start also passes the
game's own arguments followed by the ones set in Options › Launch Options, so a
parameter added for a test (or for the game) reaches the executable. The same
game is acted on at most once every 10 minutes, so a
crash loop cannot turn into a download loop. `runtimeCrashScan` (Settings ›
Read Windows Crash Records) and `runtimeEnabled` switch the automatic path off
completely.

## Configuration

Settings › Runtime Libraries:

| Setting | Default | Meaning |
| --- | --- | --- |
| `runtimeEnabled` | `true` | Detect and repair launch errors automatically |
| `runtimeMode` | `ask` | `ask`: download + verify, then one confirmation. `auto`: install as soon as the download is verified |
| `runtimeRepoUrl` | `''` | HTTPS catalog address (GitHub raw, release asset, mirror), a `file://` URL or an absolute path. Empty = the built-in catalog |
| `runtimeRepoParams` | `arch=auto&channel=stable` | `key=value` parameters for the URL; `{arch}`, `{channel}` and `{version}` are replaced. Other keys are appended as a query string only with `append=1` |
| `runtimeArch` | `auto` | `auto` reads the game's `.exe`; `x64`/`x86` force a build |
| `runtimeMaxMB` | `200` | A larger package is refused instead of downloaded |
| `runtimeTimeout` | `20` | Seconds the repository gets to answer before the saved catalog is used |
| `runtimeAllowDllCopy` | `false` | Allow catalog items to put DLL files into a game's folder (each existing file is backed up first) |
| `runtimeCrashScan` | `true` | Read Windows' crash record for store-launched games |

### Catalog format (schema 1)

```json
{
  "schema": 1,
  "name": "Example Runtime Repository",
  "version": "2026.12.1",
  "updated": "2026-12-10",
  "homepage": "https://example.com/runtime",
  "items": [
    {
      "id": "vcredist-x64",
      "name": "Microsoft Visual C++ 2015-2022 Redistributable (x64)",
      "kind": "installer",
      "arch": "x64",
      "version": "14.x",
      "url": "https://example.com/vc_redist.x64.exe",
      "size": 25635768,
      "sha256": "optional; checked when present",
      "verify": "authenticode",
      "publisher": "Microsoft Corporation",
      "silentArgs": ["/install", "/quiet", "/norestart"],
      "exitCodes": [0, 1638, 3010],
      "recommended": true,
      "provides": ["msvcp140.dll", "vcruntime140.dll"],
      "fixes": {
        "codes": ["0xc0000135", "0xc000007b", "0xc0000142"],
        "modules": ["msvcp140.dll", "vcruntime140.dll"]
      },
      "note": "Why this is here."
    },
    {
      "id": "my-dlls",
      "name": "An open-source DLL pack",
      "kind": "dll",
      "arch": "x64",
      "files": [
        { "name": "example.dll", "url": "https://example.com/example.dll", "sha256": "64 hex characters" }
      ],
      "dest": "game"
    },
    {
      "id": "dxvk",
      "name": "A zip from a GitHub release",
      "kind": "archive",
      "arch": "x64",
      "url": "https://github.com/owner/repo/releases/download/v1/pack.zip",
      "files": [{ "name": "x64/d3d11.dll" }],
      "dest": "game"
    }
  ]
}
```

- `installer`: downloaded, verified, run with `silentArgs` (default
  `/install /quiet /norestart`). Exit codes other than 0/1638/3010 are errors
  unless `exitCodes` lists them.
- `dll`: direct file URLs; copied into the game folder only when
  **Allow DLL Files** is on (`dest: "runtime"` keeps them in the launcher's
  runtime folder instead).
- `archive`: a `.zip` or `.tar.gz`; `files[].name` picks entries inside it.
- Items whose `arch` does not match are skipped (`any` always matches).
- Invalid items are dropped with a warning in the log; a catalog with no usable
  item is an error.
- Only `https://`, `http://127.0.0.1`/`localhost` (a local mirror) and local
  files are accepted.

## Failure handling

| Failure | Behaviour |
| --- | --- |
| Repository unreachable or not JSON | Falls back to the last good catalog (30 days), then to the built-in one; the state says which |
| Download fails, times out or is too large | Retried per item; if none succeeds the state is `error` with the reason, nothing is installed |
| Checksum mismatch | The file is deleted and refused; another mirror can be added as a second item |
| Signature missing / wrong publisher | The installer is not run and is deleted |
| No matching item | Repair ends as `error`: "No runtime library in the repository matches this error…"; no guessing |
| UAC refused (1223) | Reported as cancelled; no partial install, nothing else is touched |
| Installer fails | Its exit code is reported; already installed items stay installed |
| Launcher quits mid-job | Downloads are `.part` files and are ignored; the next run starts cleanly |
| Game's folder is not writable | The DLL is left in the cache and an error says so; no partial copy |

Every file written into a game folder is copied to `<file>.ps5l-backup-<time>`
first, listed in `runtime/backups.json`, and restored by **Restore Backed-up
DLLs**. The launcher never deletes a game, save, config or file it did not add.
Installers install system-wide through Windows, as any redistributable does;
they are not removed by a rollback (use Windows' Apps settings).

## Verification

1. **Static and unit tests** (no GUI):

   ```bash
   node --check main/runtime.js
   node --check main/main.js
   node --check main/launcher.js
   npm run test:runtime        # catalog, detection, download, backup, rollback,
                               # ask/apply, cache and built-in fallbacks, cancel
   npm run test:runtime:live   # also downloads the DirectX installer (295 KB)
                               # and checks its Authenticode signature
   ```

   Everything it writes goes to a temporary folder and is removed at the end;
   no installer is run and no game is touched. Expected output ends with
   `ALL TESTS PASSED`.

2. **Build** (Electron route, since the Rust toolchain is not installed here):

   ```bash
   npm install
   npm run build:native
   npx electron-builder --win dir -c.directories.output=dist/pack
   ```

   Then check the catalog is inside the package:

   ```bash
   node -e "const a=require('@electron/asar');console.log(a.listPackage('dist/pack/win-unpacked/resources/app.asar').filter(f=>f.includes('runtime')))"
   ```

3. **In the launcher**
   - Settings › Runtime Libraries shows the built-in repository (**3 items**)
     after **Load Repository Now**; no network needed.
   - Press **Repair Missing Libraries** and confirm: the DirectX web installer
     (≈295 KB) downloads, its signature is checked, and a UAC prompt appears.
     Cancelling it reports "cancelled", not a crash.
   - Set **Repository Address** to a bad HTTPS URL and press **Load Repository
     Now**: the state shows the fallback warning and the items still load from
     the saved/built-in catalog.
   - Turn **Allow DLL Files** on, put a catalog with a small DLL next to the
     game, repair, then **Restore Backed-up DLLs**: the file is back (or gone,
     if the launcher added it) and `runtime/backups.json` is empty.

4. **Automatic path** (simulate a missing DLL, no installer is run):
   - Copy `C://Windows//System32//cmd.exe` to a test folder (a unique file name,
     so the game monitor has no other process to confuse it with), add it with
     **Add game › Executable**, then give it the launch arguments
     `/c exit -1073741515` (Options › Launch Options). `-1073741515` is
     `0xc0000135` as a signed 32-bit number.
   - Launch it: the launcher detects the exit code, downloads the Visual C++
     Redistributable and the DirectX runtime, and the confirmation dialog lists
     `vcredist-x64` and `directx-enduser`. Choosing cancel leaves nothing
     installed; the downloads stay in the cache.
   - With mode `auto`, the same happens without the dialog (a UAC prompt still
     appears for the installer).
   - A normal exit (code 0) and a log naming `d3d11.dll` must produce no
     notification and no download.

## Limits

- The Rust (Tauri) build does not have this feature yet: the interface detects
  it and says so instead of failing. Porting it means a Rust version of
  `main/runtime.js` (HTTP, hash, signature, installer) behind the same
  `runtime:*` channels in `src-tauri/src/ipc.rs`.
- No automatic retry on the next launch after a failure: the user is told what
  went wrong, and the next error triggers detection again.
- Packages are not deleted automatically; the runtime folder is opened from
  Settings.

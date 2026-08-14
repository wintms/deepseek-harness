# `@deepseek-ai/dsh-desktop`

English | [中文](README.zh.md)

The macOS desktop client for DeepSeek Harness: an Electron shell that owns a local `dsh web` host child process and displays that host's loopback Web surface in a `BrowserWindow`.

The shell does not reimplement the agent. Its only jobs are to bundle a runnable runtime closure (a matching Node binary plus the built `dsh` CLI and Web frontend), spawn `dsh web` on a loopback port, and load that URL. The window loads the host's own URL — never the frontend `dist` directly — because only `dsh web` injects `window.__DSH_BOOT__`, the boot manifest the Web shell requires.

## Layout

```
src/main.ts                 Electron main process: window, single-instance lock, host lifecycle
src/host.ts                 WebHost: spawns the bundled Node against the bundled dsh CLI,
                            treats the `dsh web: http://…` line as the readiness signal, tears
                            the child down on quit
scripts/sync-runtime-manifest.mjs   regenerates runtime/package.json (the deploy-root manifest)
scripts/stage-runtime.mjs           materializes runtime/staged/app/ (Node binary + deployed closure)
scripts/gen-icon.sh                 renders build/icon.icns from the Web shell favicon
runtime/package.json         dependency-only deploy root; its closure is the packaged runtime
runtime/staged/app/          build output (gitignored): node/bin/node + node_modules/…
electron-builder.yml         DMG + ZIP targets, hardened runtime, entitlements, notarization
```

The child process runs from a real directory (`extraResources`, never inside `app.asar`) because it must read and execute plain files and native addons.

## Requirements

- macOS (host architecture); Node ≥ 22.19, `pnpm`, and the built repo artifacts (`pnpm run build` from the repository root).
- `electron` and `electron-builder` are dev dependencies installed by the root `pnpm install`.

## Scripts

From this directory (`pnpm --filter @deepseek-ai/dsh-desktop run <script>`):

| Script | Purpose |
|---|---|
| `build` | Compile the main process with `tsc` into `lib/`. |
| `sync-runtime-manifest` | Regenerate `runtime/package.json` from the current workspace closure. |
| `stage` | Build the runtime closure into `runtime/staged/app/` (deploy + bundled Node). |
| `gen-icon` | Render `build/icon.icns` from the Web shell favicon. |
| `start` | `build` + `stage`, then run the app under the local `electron`. |
| `dist` | `build` + `stage`, then package `dmg` and `zip` into `dist/`. |
| `dist:dir` | Same, but an unpacked `.app` only (`electron-builder --dir`). |

`stage` downloads the pinned Node binary for the host architecture, so the resulting app runs on the machine that staged it. Cross-architecture builds (Intel vs Apple silicon) must run `stage` on that architecture.

## Signing and notarization

Signing and notarization are environment-driven, so a developer without Apple credentials still produces a runnable (unsigned) DMG:

- **Signing** — a `Developer ID Application` certificate in the keychain, or `CSC_LINK` / `CSC_KEY_PASSWORD`.
- **Notarization** — `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID`.

## Known Limitations and Deferred Work

- The child host binds `127.0.0.1` only; LAN access is out of scope for the desktop surface.
- The app is built for one host architecture at a time; universal builds are not staged.
- No menu bar, tray, or auto-update yet; the window is the only chrome.

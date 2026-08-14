/**
 * Electron main process for the DeepSeek Harness macOS desktop client.
 *
 * The desktop shell does not reimplement the agent: it owns a local `dsh web`
 * host child process and displays that host's loopback Web surface in a
 * BrowserWindow. The window loads the host's own URL (never the frontend
 * `dist` directly) because only `dsh web` injects `window.__DSH_BOOT__` — the
 * boot manifest the shell library requires.
 * @module @deepseek-ai/dsh-desktop/main
 */

import { app, BrowserWindow, dialog, shell } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { anchorsFrom, HostStartError, WebHost } from './host.js'

/** Runtime closure directory inside the packaged app bundle's Resources. */
const PACKAGED_RUNTIME = 'runtime'
/** Runtime closure directory when running from a source checkout. */
const DEV_STAGED_RUNTIME = join('runtime', 'staged')

let mainWindow: BrowserWindow | undefined
let host: WebHost | undefined

/** The bundled runtime root, resolved by whether the app is packaged. */
function runtimeRoot(): string {
  return app.isPackaged
    ? join(process.resourcesPath, PACKAGED_RUNTIME)
    : join(app.getAppPath(), DEV_STAGED_RUNTIME)
}

/** The host's home: profiles, config, and durable sessions under userData. */
function hostHome(): string {
  return join(app.getPath('userData'), 'dsh-home')
}

/** Fail visibly: the app cannot be used without a running host. */
function fail(message: string, detail?: string): void {
  const text = detail === undefined ? message : `${message}\n\n${detail}`
  dialog.showErrorBox('DeepSeek Harness', text)
  app.quit()
}

/** Create the single application window over the host URL. */
function createWindow(url: string): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 480,
    title: 'DeepSeek Harness',
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  mainWindow = win
  win.once('ready-to-show', () => { win.show() })
  win.on('closed', () => { mainWindow = undefined })
  // New windows and in-app links to non-host origins open in the user's browser;
  // the host origin itself stays in-app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith('http://127.0.0.1:') && !url.startsWith('http://localhost:')) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, target) => {
    if (target !== url) {
      event.preventDefault()
      if (!target.startsWith('http://127.0.0.1:') && !target.startsWith('http://localhost:')) {
        void shell.openExternal(target)
      }
    }
  })
  void win.loadURL(url)
}

async function boot(): Promise<void> {
  const root = runtimeRoot()
  const anchors = anchorsFrom(root, hostHome())
  if (!existsSync(anchors.nodeBin) || !existsSync(anchors.dshBin)) {
    fail(
      'The bundled DeepSeek Harness runtime is missing.',
      `Expected ${anchors.nodeBin} and ${anchors.dshBin}. Run "pnpm run stage" first (dev) or rebuild the app (packaged).`,
    )
    return
  }
  host = new WebHost(anchors)
  try {
    const url = await host.start()
    createWindow(url)
  } catch (error) {
    if (error instanceof HostStartError) {
      fail('The local agent host failed to start.', error.stderr || error.message)
    } else {
      fail('The local agent host failed to start.', error instanceof Error ? error.message : String(error))
    }
  }
}

// One instance: a second launch focuses the existing window instead of racing a
// second host on the same DSH_HOME.
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow === undefined) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })
  app.whenReady().then(boot).catch((error: unknown) => {
    fail('Failed to start DeepSeek Harness.', error instanceof Error ? error.message : String(error))
  })
}

app.on('window-all-closed', () => {
  // A desktop client quits when its window closes, on every platform.
  app.quit()
})

// Stop the host child before the process exits so a quit never strands an
// orphaned `dsh web` server. `will-quit` defers the exit until the child is
// down; the second pass (hostStopped) lets the quit proceed.
let hostStopped = false
app.on('will-quit', (event) => {
  if (hostStopped) return
  event.preventDefault()
  const stopped = host === undefined ? Promise.resolve() : host.stop()
  void stopped.finally(() => {
    hostStopped = true
    app.quit()
  })
})

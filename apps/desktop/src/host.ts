/**
 * Owns the local `dsh web` host child process for the desktop shell. It spawns
 * the bundled Node runtime against the bundled dsh CLI, treats the printed
 * `dsh web: http://127.0.0.1:<port>` line as the readiness signal (the web
 * bundle prints it only after the Loader tree has settled, so it is the same
 * signal the CLI's own supervisors RPC on), and tears the process down on quit.
 * @module @deepseek-ai/dsh-desktop/host
 */

import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { join } from 'node:path'

/** The readiness line the web bundle prints once the tree has settled. */
const READY_PATTERN = /dsh web:\s+(http:\/\/[0-9.]+:\d+)/

/** Milliseconds to wait for the readiness line before failing the start. */
const DEFAULT_READY_TIMEOUT_MS = 30_000

/** Milliseconds a SIGTERM'd host gets to exit before it is SIGKILLed. */
const STOP_GRACE_MS = 3_000

/** Resolved filesystem anchors for one host run. */
export interface HostAnchors {
  /** Absolute path of the Node executable that runs the CLI. */
  nodeBin: string
  /** Absolute path of the dsh CLI entry (`lib/bin.js`). */
  dshBin: string
  /** `DSH_HOME` for the child: profiles, config, and durable sessions live here. */
  home: string
}

/** A host that failed to reach readiness, carrying the captured stderr. */
export class HostStartError extends Error {
  constructor(message: string, readonly stderr: string) {
    super(message)
    this.name = 'HostStartError'
  }
}

/** Manages one `dsh web` child process across the app's lifetime. */
export class WebHost {
  private child: ChildProcess | undefined
  private stdout = ''
  private stderr = ''

  constructor(private readonly anchors: HostAnchors) {}

  /** True while a child is spawned and has not exited. */
  get running(): boolean {
    const child = this.child
    return child !== undefined && child.exitCode === null && child.signalCode === null
  }

  /**
   * Spawn the host and resolve the canonical loopback URL once its readiness
   * line is printed. Rejects on timeout or if the child exits first.
   * @param timeoutMs - readiness deadline in milliseconds.
   * @returns the `http://127.0.0.1:<port>` URL the window loads.
   */
  start(timeoutMs: number = DEFAULT_READY_TIMEOUT_MS): Promise<string> {
    if (this.running) {
      return Promise.reject(new HostStartError('host: already running', ''))
    }
    this.stdout = ''
    this.stderr = ''
    const child = spawn(this.anchors.nodeBin, [this.anchors.dshBin, 'web', '--host', '127.0.0.1', '--port', '0'], {
      env: { ...process.env, DSH_HOME: this.anchors.home },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    this.child = child
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => { this.stdout += chunk })
    child.stderr.on('data', (chunk: string) => { this.stderr += chunk })
    return new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new HostStartError(`host: timed out after ${timeoutMs}ms waiting for the readiness line`, this.stderr))
      }, timeoutMs)
      const onData = (): void => {
        const match = READY_PATTERN.exec(this.stdout)
        if (match === null || match[1] === undefined) return
        cleanup()
        resolve(match[1])
      }
      const onExit = (code: number | null, signal: string | null): void => {
        cleanup()
        const cause = code === null ? `signal ${signal ?? 'unknown'}` : `exit code ${code}`
        reject(new HostStartError(`host: exited before ready (${cause})`, this.stderr))
      }
      const cleanup = (): void => {
        clearTimeout(timeout)
        child.stdout.off('data', onData)
        child.off('exit', onExit)
      }
      child.stdout.on('data', onData)
      child.once('exit', onExit)
      child.once('error', (error) => {
        cleanup()
        reject(new HostStartError(`host: failed to spawn: ${error.message}`, this.stderr))
      })
    })
  }

  /**
   * Stop the child if it is running: SIGTERM (the CLI's graceful dispose path)
   * and then SIGKILL after the grace period.
   */
  async stop(): Promise<void> {
    const child = this.child
    if (child === undefined || !this.running) return
    await new Promise<void>((resolve) => {
      const kill = (): void => { try { child.kill('SIGKILL') } catch { /* already gone */ } }
      const grace = setTimeout(kill, STOP_GRACE_MS)
      child.once('exit', () => { clearTimeout(grace); resolve() })
      try {
        child.kill('SIGTERM')
      } catch {
        kill()
      }
    })
  }
}

/** Compute the bundled runtime layout anchors from the runtime root directory. */
export function anchorsFrom(runtimeRoot: string, home: string): HostAnchors {
  return {
    nodeBin: join(runtimeRoot, 'app', 'node', 'bin', 'node'),
    dshBin: join(runtimeRoot, 'app', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'),
    home,
  }
}

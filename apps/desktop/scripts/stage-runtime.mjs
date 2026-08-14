#!/usr/bin/env node
/**
 * stage-runtime.mjs — materialize the desktop runtime closure into
 * `apps/desktop/runtime/staged/app/`: a pinned Node binary plus the
 * pnpm-deployed closure of the `dsh-desktop-runtime` manifest. The packaged
 * Electron shell spawns `app/node/bin/node` against
 * `app/node_modules/@deepseek-ai/dsh/lib/bin.js` (see `src/host.ts`), so both
 * anchors must exist as real files.
 *
 * The deploy mirrors scripts/build-exe-for-python-sdk.ts: `pnpm deploy
 * --legacy` with a hoisted linker, `link-workspace-packages=false` so
 * workspace packages pack by their `files` field (lean: `@deepseek-ai/dsh`
 * contributes `lib/` + `config`, `@deepseek-ai/dsh-web-frontend` its `dist/`),
 * then the legacy hoister's direct-dependency omissions are restored from the
 * deploy source and every remaining symlink is dereferenced into a file copy.
 * The child Node process runs from `extraResources` outside `app.asar` and
 * must read and execute plain files.
 *
 * Usage: `node scripts/stage-runtime.mjs`. Requires built repo artifacts
 * (`pnpm run build` from the repository root) and pnpm on `PATH`.
 * @module dsh-desktop/stage-runtime
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, cp, lstat, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const desktopDir = resolve(here, '..')
const root = resolve(desktopDir, '../..')

/** The deploy-root manifest whose dependency closure is the packaged runtime. */
const DEPLOY_ROOT_PACKAGE = 'dsh-desktop-runtime'
/**
 * Where the materialized runtime lands (gitignored). The closure is nested
 * under `app/` because electron-builder's copy filter always drops a
 * `node_modules` at the top level of an `extraResources` source; a nested
 * `app/node_modules` is a "sub-node_modules" and is copied. `src/host.ts`
 * resolves the same `app/` prefix at boot.
 */
const STAGING = join(desktopDir, 'runtime', 'staged', 'app')
/** The whole staged directory: cleared so a layout change leaves no stale tree. */
const STAGING_PARENT = join(desktopDir, 'runtime', 'staged')
/** Legacy deploy may hoist direct packages beside this source tree. */
const DEPLOY_SOURCE_NODE_MODULES = join(desktopDir, 'runtime', 'node_modules')
/** Pinned Node binary. Same major as the install Node, so native addons match ABI. */
const NODE_VERSION = process.env.DSH_DESKTOP_NODE_VERSION ?? 'v22.23.2'
/** Node dist platform-arch suffix. */
const NODE_TARGET = darwinTarget()

/** Runtime anchors the Electron shell resolves at boot (see src/host.ts). */
const ANCHOR_NODE_BIN = join('node', 'bin', 'node')
const ANCHOR_DSH_BIN = join('node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
const ANCHOR_FRONTEND_INDEX = join('node_modules', '@deepseek-ai', 'dsh-web-frontend', 'dist', 'index.html')

/**
 * Resolve the Node dist download suffix for this host. Only macOS is staged:
 * the desktop client is a macOS product and `electron-builder.yml` configures
 * the `mac` target only.
 * @returns `darwin-arm64` or `darwin-x64`.
 */
function darwinTarget() {
  if (process.platform !== 'darwin') {
    throw new Error(`stage-runtime: this client stages macOS only, not ${process.platform}.`)
  }
  if (process.arch !== 'arm64' && process.arch !== 'x64') {
    throw new Error(`stage-runtime: unsupported macOS architecture ${process.arch}.`)
  }
  return `darwin-${process.arch}`
}

/** The pnpm executable, overridable for non-PATH installs. */
function pnpmBin() {
  return process.env.DSH_PNPM ?? 'pnpm'
}

/** Render a command for logs and errors. */
function formatCommand(command, args) {
  return [command, ...args].map(part => (part.includes(' ') ? JSON.stringify(part) : part)).join(' ')
}

/** Run one subprocess with inherited stdio; non-zero exit rejects. */
function run(command, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      stdio: 'inherit',
      // Artifact builds must not mutate or validate a developer's Git hooks.
      env: { ...process.env, CI: 'true' },
    })
    child.once('error', (error) => {
      reject(new Error(`stage-runtime: ${command} failed to spawn: ${error.message}`))
    })
    child.once('exit', (code, signal) => {
      if (code === 0) {
        resolvePromise()
        return
      }
      const cause = code === null ? `signal ${signal ?? 'unknown'}` : `exit code ${code}`
      reject(new Error(`stage-runtime: ${formatCommand(command, args)} failed (${cause})`))
    })
  })
}

/** Deploy the runtime manifest closure into the staging directory. */
async function deployClosure() {
  if (STAGING_PARENT === root || root.startsWith(STAGING_PARENT + sep)) {
    throw new Error(`stage-runtime: refusing to clear staging dir ${STAGING_PARENT}: it contains the repo root.`)
  }
  await rm(STAGING_PARENT, { recursive: true, force: true })
  await run(pnpmBin(), [
    '--filter', DEPLOY_ROOT_PACKAGE, 'deploy',
    '--legacy',
    '--prod',
    '--config.node-linker=hoisted',
    '--config.auto-install-peers=false',
    '--config.link-workspace-packages=false',
    STAGING,
  ])
}

/**
 * Restore direct packages that pnpm's legacy hoister places beside the deploy
 * source instead of in the target. Only a few direct dependencies are omitted;
 * the manifest supplies every peer, so package-local node_modules trees are
 * dropped to preserve one flat Cordis instance and a symlink-free payload.
 */
async function restoreLegacyHoists() {
  const manifestPath = join(STAGING, 'package.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  const restored = []
  for (const dependency of Object.keys(manifest.dependencies ?? {}).sort()) {
    const destination = join(STAGING, 'node_modules', dependency)
    if (existsSync(destination)) continue
    const source = join(DEPLOY_SOURCE_NODE_MODULES, dependency)
    if (!existsSync(source)) {
      throw new Error(`stage-runtime: deployed dependency ${dependency} is absent from both ${destination} and ${source}.`)
    }
    await mkdir(dirname(destination), { recursive: true })
    const nestedNodeModules = join(source, 'node_modules')
    await cp(source, destination, {
      recursive: true,
      dereference: true,
      filter: path => path !== nestedNodeModules && !path.startsWith(nestedNodeModules + sep),
    })
    restored.push(dependency)
  }
  const stillMissing = Object.keys(manifest.dependencies ?? {})
    .filter(dependency => !existsSync(join(STAGING, 'node_modules', dependency)))
  if (stillMissing.length > 0) {
    throw new Error(`stage-runtime: staged dependencies remain missing: ${stillMissing.join(', ')}.`)
  }
  if (restored.length > 0) {
    console.log(`stage-runtime: restored legacy deploy hoists: ${restored.join(', ')}`)
  }
}

/** Return the first symbolic link below a directory, if one exists. */
async function findSymlink(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    const metadata = await lstat(path)
    if (metadata.isSymbolicLink()) return path
    if (metadata.isDirectory()) {
      const nested = await findSymlink(path)
      if (nested !== undefined) return nested
    }
  }
  return undefined
}

/**
 * Replace deploy-time package links with files, drop `.bin` shims (the shell
 * spawns the dsh entry directly, never a bin), and reject any remaining link.
 */
async function materializeStagedLinks() {
  const nodeModules = join(STAGING, 'node_modules')
  let remaining = await findSymlink(nodeModules)
  while (remaining !== undefined) {
    const segments = remaining.slice(nodeModules.length + 1).split(sep)
    const binIndex = segments.lastIndexOf('.bin')
    if (binIndex >= 0) {
      await rm(join(nodeModules, ...segments.slice(0, binIndex + 1)), { recursive: true, force: true })
      remaining = await findSymlink(nodeModules)
      continue
    }
    const destination = remaining
    const source = await realpath(destination)
    const nestedNodeModules = join(source, 'node_modules')
    await rm(destination, { recursive: true, force: true })
    await cp(source, destination, {
      recursive: true,
      dereference: true,
      filter: path => path !== nestedNodeModules && !path.startsWith(nestedNodeModules + sep),
    })
    remaining = await findSymlink(nodeModules)
  }
}

/** Download the pinned Node binary and place `node/bin/node` in the staging tree. */
async function stageNode() {
  const archive = `node-${NODE_VERSION}-${NODE_TARGET}.tar.gz`
  const url = `https://nodejs.org/dist/${NODE_VERSION}/${archive}`
  const tmp = join(STAGING, '.node-download')
  await mkdir(tmp, { recursive: true })
  const tarball = join(tmp, archive)
  try {
    console.log(`stage-runtime: downloading ${url}`)
    const response = await fetch(url)
    if (!response.ok) {
      throw new Error(`stage-runtime: ${url} returned HTTP ${response.status}`)
    }
    await writeFile(tarball, Buffer.from(await response.arrayBuffer()))
    // The archive member is `node-<version>-<target>/bin/node`; strip both
    // leading components so the binary lands at `.node-download/node`.
    await run('tar', ['-xzf', tarball, '-C', tmp, '--strip-components=2', `${archive.replace(/\.tar\.gz$/, '')}/bin/node`])
  } finally {
    // The tarball is large; drop it as soon as the binary is extracted.
    await rm(tarball, { force: true })
  }
  const nodeBin = join(tmp, 'node')
  if (!existsSync(nodeBin)) {
    throw new Error(`stage-runtime: Node binary not extracted from ${archive}.`)
  }
  const destination = join(STAGING, ANCHOR_NODE_BIN)
  await mkdir(dirname(destination), { recursive: true })
  await cp(nodeBin, destination, { dereference: true })
  await chmod(destination, 0o755)
  await rm(tmp, { recursive: true, force: true })
}

/** Fail loud unless every runtime anchor the shell needs is a real file. */
async function verifyAnchors() {
  const missing = []
  for (const anchor of [ANCHOR_NODE_BIN, ANCHOR_DSH_BIN, ANCHOR_FRONTEND_INDEX]) {
    if (!existsSync(join(STAGING, anchor))) missing.push(anchor)
  }
  if (missing.length > 0) {
    throw new Error(
      'stage-runtime: staged runtime is incomplete, missing:\n'
      + `  ${missing.map(anchor => join(STAGING, anchor)).join('\n  ')}\n`
      + 'Run `pnpm run build` from the repository root first so lib/ and dist/ artifacts exist.',
    )
  }
  console.log(`stage-runtime: staged ${STAGING} (${NODE_VERSION}-${NODE_TARGET})`)
}

await deployClosure()
await restoreLegacyHoists()
await materializeStagedLinks()
await stageNode()
await verifyAnchors()

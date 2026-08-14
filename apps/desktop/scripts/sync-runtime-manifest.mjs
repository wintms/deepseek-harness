#!/usr/bin/env node
/**
 * Regenerate `apps/desktop/runtime/package.json` — the dependency-only deploy
 * root whose closure is bundled into the desktop app. The manifest must list
 * every required workspace package (dependencies, optionalDependencies, and
 * non-optional peerDependencies) because the deploy runs with
 * `auto-install-peers=false`. This mirrors the walk in
 * scripts/verify-runtime-closure.ts but additionally scans `apps/*`, because
 * the desktop closure roots at `@deepseek-ai/dsh` (apps/cli) and includes
 * `@deepseek-ai/dsh-web-frontend` (apps/web).
 */
import { globSync, mkdirSync } from 'node:fs'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../../..')

const ROOT_DEP = '@deepseek-ai/dsh'
const MANIFEST_PATH = resolve(root, 'apps/desktop/runtime/package.json')
const MANIFEST_NAME = 'dsh-desktop-runtime'
const VERSION = '0.0.1'

/** Read one package manifest as JSON. */
function readManifest(rel) {
  return JSON.parse(readFileSync(resolve(root, rel), 'utf8'))
}

/** Workspace packages: every manifest the closure may name as a workspace dep. */
const workspace = new Map()
for (const rel of [
  ...globSync('packages/*/*/package.json', { cwd: root }),
  ...globSync('vendor/*/package.json', { cwd: root }),
  ...globSync('apps/*/package.json', { cwd: root }),
]) {
  const manifest = readManifest(rel)
  if (typeof manifest.name === 'string') workspace.set(manifest.name, manifest)
}

// Breadth-first closure from the CLI package over workspace deps and required
// workspace peers.
const seen = new Set([ROOT_DEP])
const queue = [ROOT_DEP]
for (let index = 0; index < queue.length; index += 1) {
  const name = queue[index]
  const manifest = workspace.get(name)
  if (manifest === undefined) continue
  const peers = manifest.peerDependencies ?? {}
  const peerMeta = manifest.peerDependenciesMeta ?? {}
  const all = { ...(manifest.dependencies ?? {}), ...(manifest.optionalDependencies ?? {}), ...peers }
  for (const dep of Object.keys(all)) {
    if (!workspace.has(dep) || seen.has(dep)) continue
    if (peers[dep] !== undefined && peerMeta[dep]?.optional === true) continue
    seen.add(dep)
    queue.push(dep)
  }
}

const manifest = {
  name: MANIFEST_NAME,
  version: VERSION,
  description: 'Dependency-only deploy root for the DeepSeek Harness macOS desktop client; pnpm deploy materializes this manifest and its node_modules closure.',
  private: true,
  type: 'module',
  dependencies: Object.fromEntries([...seen].sort().map(name => [name, 'workspace:^'])),
}

mkdirSync(dirname(MANIFEST_PATH), { recursive: true })
writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`sync-runtime-manifest: wrote ${seen.size} workspace dependencies to ${MANIFEST_PATH}`)

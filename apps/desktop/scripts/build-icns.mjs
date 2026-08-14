#!/usr/bin/env node
/**
 * build-icns.mjs — assemble a modern `.icns` file from a Retina iconset of
 * PNGs. This is the deterministic, dependency-free equivalent of
 * `iconutil -c icns`, used because iconutil is unavailable in some build
 * environments. The `.icns` container is a 8-byte header plus one entry per
 * PNG: a 4-byte big-endian OSType tag, a 4-byte big-endian entry length, and
 * the PNG bytes. Every entry uses PNG data, matching the modern format macOS
 * writes for these tags.
 *
 * Usage: `node scripts/build-icns.mjs <iconset-dir> <output.icns>`
 * @module dsh-desktop/build-icns
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Filename → OSType tag, in the order iconutil emits a Retina set. */
const ENTRIES = [
  ['icon_16x16.png', 'icp4'],
  ['icon_16x16@2x.png', 'ic11'],
  ['icon_32x32.png', 'icp5'],
  ['icon_32x32@2x.png', 'ic12'],
  ['icon_128x128.png', 'ic07'],
  ['icon_128x128@2x.png', 'ic13'],
  ['icon_256x256.png', 'ic08'],
  ['icon_256x256@2x.png', 'ic14'],
  ['icon_512x512.png', 'ic09'],
  ['icon_512x512@2x.png', 'ic10'],
]

/**
 * Encode one OSType as its 4-byte ASCII tag.
 * @param tag - the four-character type, e.g. `ic07`.
 * @returns the tag bytes.
 */
function tagBytes(tag) {
  const bytes = Buffer.from(tag, 'latin1')
  if (bytes.length !== 4) throw new Error(`build-icns: tag ${JSON.stringify(tag)} is not 4 bytes`)
  return bytes
}

const iconset = process.argv[2]
const output = process.argv[3]
if (iconset === undefined || output === undefined) {
  console.error('build-icns: usage: node scripts/build-icns.mjs <iconset-dir> <output.icns>')
  process.exit(1)
}

const chunks = []
let total = 8 // "icns" magic + 4-byte total length
for (const [filename, tag] of ENTRIES) {
  const png = readFileSync(join(iconset, filename))
  const entryLength = 8 + png.length
  chunks.push(tagBytes(tag), Buffer.from([entryLength >>> 24, entryLength >>> 16, entryLength >>> 8, entryLength & 0xff]), png)
  total += entryLength
}

const header = Buffer.alloc(8)
header.write('icns', 0, 'latin1')
header.writeUInt32BE(total, 4)
writeFileSync(output, Buffer.concat([header, ...chunks]))
console.log(`build-icns: wrote ${output} (${total} bytes)`)

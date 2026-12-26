// SPDX-License-Identifier: AGPL-3.0-only
// Reads an npm package tarball (.tgz) into a folder with Node's zlib only: no npm, no Node on PATH, no shell. Used to fetch the one package Acira may not
// ship (Anthropic's Agent SDK) on the person's click. Hostile-archive safe: every path is confined to the target folder, links and device files are
// skipped, and entry count / unpacked size are capped.

import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize, relative, sep } from 'node:path'
import { gunzipSync } from 'node:zlib'

export const MAX_ENTRIES = 20_000
export const MAX_UNPACKED_BYTES = 300 * 1024 * 1024

export class TarballError extends Error {
  constructor(
    readonly code: 'integrity' | 'format' | 'too_big' | 'unsafe_path',
    message: string,
  ) {
    super(message)
    this.name = 'TarballError'
  }
}

/** Checks a Subresource-Integrity string ("sha512-<base64>") against the bytes. Throws TarballError('integrity'). */
export function verifyIntegrity(data: Uint8Array, integrity: string): void {
  const m = /^(sha512|sha384|sha256)-([A-Za-z0-9+/=]+)$/.exec(integrity.trim())
  if (!m) throw new TarballError('integrity', 'The download has no usable checksum.')
  const digest = createHash(m[1]!).update(data).digest('base64')
  if (digest !== m[2]) throw new TarballError('integrity', 'The download does not match its checksum, so it was not used.')
}

function str(buf: Buffer, start: number, len: number): string {
  const end = buf.indexOf(0, start)
  return buf.toString('utf8', start, end >= 0 && end < start + len ? end : start + len)
}

function octal(buf: Buffer, start: number, len: number): number {
  const t = str(buf, start, len).trim()
  return t ? parseInt(t, 8) : 0
}

function parsePax(body: Buffer): Record<string, string> {
  const out: Record<string, string> = {}
  let i = 0
  while (i < body.length) {
    const sp = body.indexOf(0x20, i)
    if (sp < 0) break
    const len = parseInt(body.toString('utf8', i, sp), 10)
    if (!Number.isFinite(len) || len <= 0) break
    const rec = body.toString('utf8', sp + 1, i + len - 1)
    const eq = rec.indexOf('=')
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1)
    i += len
  }
  return out
}

export interface ExtractResult {
  files: number
  bytes: number
}

/**
 * Unpack `tgz` into `destDir`, dropping the first path segment (npm tarballs wrap everything in "package/"). Returns what was written.
 */
export function extractTgz(tgz: Uint8Array, destDir: string): ExtractResult {
  let tar: Buffer
  try {
    tar = gunzipSync(tgz, { maxOutputLength: MAX_UNPACKED_BYTES + 16 * 1024 * 1024 })
  } catch (e) {
    throw new TarballError(e instanceof RangeError ? 'too_big' : 'format', 'The download is not a valid package archive.')
  }
  const root = normalize(destDir)
  let off = 0
  let files = 0
  let bytes = 0
  let entries = 0
  let paxPath: string | undefined
  let longName: string | undefined
  while (off + 512 <= tar.length) {
    const header = tar.subarray(off, off + 512)
    if (header.every((b) => b === 0)) break
    const size = octal(header, 124, 12)
    const type = String.fromCharCode(header[156] || 0x30)
    let name = str(header, 0, 100)
    const prefix = str(header, 345, 155)
    if (header.toString('ascii', 257, 262) === 'ustar' && prefix) name = `${prefix}/${name}`
    const bodyStart = off + 512
    const next = bodyStart + Math.ceil(size / 512) * 512
    if (size < 0 || bodyStart + size > tar.length) throw new TarballError('format', 'The package archive is truncated.')
    const body = tar.subarray(bodyStart, bodyStart + size)
    off = next
    if (type === 'x') {
      paxPath = parsePax(body).path
      continue
    }
    if (type === 'g') continue
    if (type === 'L') {
      longName = str(body, 0, body.length)
      continue
    }
    if (paxPath) name = paxPath
    if (longName) name = longName
    paxPath = undefined
    longName = undefined
    if (++entries > MAX_ENTRIES) throw new TarballError('too_big', 'The package archive has too many files.')
    if (type !== '0' && type !== '\0' && type !== '5') continue // links, devices, fifos: skipped
    const segs = name.split('/').filter(Boolean)
    segs.shift() // "package/"
    if (segs.length === 0) continue
    const rel = segs.join('/')
    if (isAbsolute(rel) || /^[A-Za-z]:/.test(rel) || segs.some((s) => s === '..' || s === '.' || s.includes('\0') || s.includes('\\') || s.includes(':'))) {
      throw new TarballError('unsafe_path', 'The package archive has a file outside its folder, so it was not used.')
    }
    const target = join(root, ...segs)
    const inside = relative(root, target)
    if (inside.startsWith('..') || isAbsolute(inside) || inside.split(sep).includes('..')) throw new TarballError('unsafe_path', 'The package archive has a file outside its folder, so it was not used.')
    if (type === '5') {
      mkdirSync(target, { recursive: true })
      continue
    }
    bytes += size
    if (bytes > MAX_UNPACKED_BYTES) throw new TarballError('too_big', 'The package is larger than expected, so it was not used.')
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, body)
    files++
  }
  if (files === 0) throw new TarballError('format', 'The package archive is empty.')
  return { files, bytes }
}

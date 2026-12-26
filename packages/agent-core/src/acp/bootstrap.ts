// SPDX-License-Identifier: AGPL-3.0-only
// Finishing the set-up of an ACP adapter WITHOUT npm or Node on the person's computer.
//
// The installer ships the adapters (Apache-2.0 / MIT, resources/acp-adapters, see scripts/stage-acp-adapters.mjs) with everything they need except one
// package: Anthropic's Agent SDK (@anthropic-ai/claude-agent-sdk, "All rights reserved", used under Anthropic's terms), which the Claude adapter imports
// and Acira therefore may NOT redistribute. For Claude Code "Set up" copies the shipped tree into Acira's data folder (ESM resolves the SDK from a
// node_modules folder above the adapter) and downloads the one SDK tarball from the public npm registry, checks it against the checksum recorded when the
// build was staged, and unpacks it next to the adapter. Codex needs no set-up: its adapter runs straight from the app.

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { cp } from 'node:fs/promises'
import { join } from 'node:path'
import { claudeSdkDir, CLAUDE_SDK_PKG } from './launch'
import { extractTgz, TarballError, verifyIntegrity } from './tarball'

export interface BundledManifest {
  version: 1
  adapters: Record<string, { package: string; version: string; /** sha256 of the adapter's dist/index.js as staged (checked before every launch) */ entrySha256?: string }>
  downloads?: { claudeSdk?: { name: string; version: string; integrity: string } }
}

export function readManifest(dir: string | undefined): BundledManifest | undefined {
  if (!dir) return undefined
  try {
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as BundledManifest
    return m && m.version === 1 && typeof m.adapters === 'object' ? m : undefined
  } catch {
    return undefined
  }
}

/** The one place the Agent SDK may come from, derived from the pinned name and version (never from a URL in a file). */
export function claudeSdkUrl(version: string): string {
  const base = CLAUDE_SDK_PKG.split('/')[1]!
  return `https://registry.npmjs.org/${CLAUDE_SDK_PKG}/-/${base}-${version}.tgz`
}

export type SetupFetch = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<{ ok: boolean; status: number; headers: { get(name: string): string | null }; arrayBuffer(): Promise<ArrayBuffer> }>

export class BootstrapError extends Error {
  constructor(
    readonly code: 'no_manifest' | 'no_pin' | 'download' | 'integrity' | 'unpack' | 'copy',
    message: string,
  ) {
    super(message)
    this.name = 'BootstrapError'
  }
}

const MAX_DOWNLOAD_BYTES = 80 * 1024 * 1024

/**
 * Copies the shipped Claude adapter tree into Acira's writable folder (the Agent SDK goes next to it). Asynchronous: thousands of small files must not
 * block the browser's main process while they are written.
 */
export async function materializeBundled(bundledDir: string, adaptersDir: string): Promise<void> {
  try {
    const target = join(adaptersDir, 'claude', 'node_modules')
    mkdirSync(target, { recursive: true })
    await cp(join(bundledDir, 'claude', 'node_modules'), target, { recursive: true, force: true })
  } catch (e) {
    throw new BootstrapError('copy', `The shipped connector could not be copied (${e instanceof Error ? e.message : 'error'}).`)
  }
}

/**
 * Downloads, verifies and unpacks Anthropic's Agent SDK into `<adaptersDir>/node_modules/@anthropic-ai/claude-agent-sdk`. Nothing is left behind on failure.
 */
export async function installClaudeSdk(manifest: BundledManifest, adaptersDir: string, fetchFn: SetupFetch, timeoutMs = 120_000): Promise<void> {
  const pin = manifest.downloads?.claudeSdk
  if (!pin || pin.name !== CLAUDE_SDK_PKG || !/^\d+\.\d+\.\d+$/.test(pin.version) || !pin.integrity) throw new BootstrapError('no_pin', 'This build does not say which version of the Agent SDK to use.')
  const url = claudeSdkUrl(pin.version)
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  let bytes: Uint8Array
  try {
    const res = await fetchFn(url, { signal: ac.signal, headers: { accept: 'application/octet-stream' } })
    if (!res.ok) throw new BootstrapError('download', `The download failed (HTTP ${res.status}).`)
    const len = Number(res.headers.get('content-length') ?? '0')
    if (len > MAX_DOWNLOAD_BYTES) throw new BootstrapError('download', 'The download is larger than expected, so it was not used.')
    bytes = new Uint8Array(await res.arrayBuffer())
    if (bytes.length > MAX_DOWNLOAD_BYTES) throw new BootstrapError('download', 'The download is larger than expected, so it was not used.')
  } catch (e) {
    if (e instanceof BootstrapError) throw e
    throw new BootstrapError('download', ac.signal.aborted ? 'The download took too long.' : 'The download failed. Check your internet connection.')
  } finally {
    clearTimeout(timer)
  }
  try {
    verifyIntegrity(bytes, pin.integrity)
  } catch (e) {
    throw new BootstrapError('integrity', e instanceof Error ? e.message : 'The download does not match its checksum.')
  }
  const finalDir = claudeSdkDir(adaptersDir)
  const tmp = `${finalDir}.tmp-${Date.now().toString(36)}`
  try {
    mkdirSync(tmp, { recursive: true })
    extractTgz(bytes, tmp)
    if (!existsSync(join(tmp, 'package.json'))) throw new TarballError('format', 'The package archive has no package.json.')
    rmSync(finalDir, { recursive: true, force: true })
    renameSync(tmp, finalDir)
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true })
    throw new BootstrapError('unpack', e instanceof Error ? e.message : 'The download could not be unpacked.')
  }
}

/** SEC-I4b: the adapter's entry file is the one that was staged with the build (its sha256 is in manifest.json). A mismatch means the file was changed after the build. */
export function entryMatchesManifest(entry: string, manifest: BundledManifest | undefined, agent: string): { ok: boolean; reason?: 'changed' | 'unreadable' } {
  const want = manifest?.adapters?.[agent]?.entrySha256
  if (!want) return { ok: true } // nothing staged for it (an npm fallback install): no claim is made
  try {
    const got = createHash('sha256').update(readFileSync(entry)).digest('hex')
    return got === want ? { ok: true } : { ok: false, reason: 'changed' }
  } catch {
    return { ok: false, reason: 'unreadable' }
  }
}

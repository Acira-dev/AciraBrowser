// SPDX-License-Identifier: AGPL-3.0-only
// Acira Guard, device side: the INSTALL key. One Ed25519 key pair per install (not per profile), made on first use. Its 32-byte seed is wrapped by the operating system's
// protected storage (the same {available, wrap, unwrap} shape as desktop/feedback/contributor-key.cjs, which gets it from passwords/vault.cjs safeStorageKeys). Where that storage
// is missing (Linux without a keyring) the seed is kept exactly as the contributor key does: plain, in a file only this user can read (mode 0600), `protected: false`, and wrapped
// the first time the storage is there. It is NOT the profile key (contributor-key.cjs) and NOT the usage id: different file, different bytes.
// The private key object never leaves this module: callers get `sign` and the public half only. The id the server expects is `installIdOf(publicKey)`.
import { createHash, createPrivateKey, createPublicKey, randomBytes, sign as edSign } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import * as nodeFs from 'node:fs'
import * as path from 'node:path'

/** What the operating system's protected storage offers (Electron safeStorage through desktop/passwords/vault.cjs safeStorageKeys). */
export interface KeyWrap { available(): boolean; wrap(buffer: Buffer): Buffer; unwrap(blob: Buffer): Buffer }

export interface InstallKeyFs {
  readFileSync(file: string, enc: 'utf8'): string
  writeFileSync(file: string, data: string, opts: { mode: number }): void
  renameSync(from: string, to: string): void
  mkdirSync(dir: string, opts: { recursive: true }): unknown
  rmSync(file: string, opts: { force: true }): void
}

export const INSTALL_KEY_FILE = 'guard-install.key.json'
const VERSION = 1
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')

const b64u = (b: Uint8Array): string => Buffer.from(b).toString('base64url')

/** The server derives the install id from the public key (src/abuse/abuse.ts installIdOf): the first 32 characters of base64url(sha256(publicKeyB64u)). */
export function installIdOf(publicKeyB64u: string): string {
  return createHash('sha256').update(publicKeyB64u, 'utf8').digest('base64url').slice(0, 32)
}

export interface InstallIdentity {
  readonly installId: string
  /** Raw 32 bytes, base64url. */
  readonly publicKey: string
  /** True when the private half is wrapped by the operating system's storage. */
  readonly protected: boolean
  /** Signs bytes with the install key (Ed25519, base64url). The only way the private half is used. */
  sign(data: Uint8Array): string
}

/** `created` (WIRE5): true only on the call that MADE the key (a brand-new install): the offline store starts empty then and only then. */
export type InstallKeyResult = { state: 'ready'; identity: InstallIdentity; created?: boolean } | { state: 'unreadable' }

export interface InstallKeyDeps { dir: string; keys?: KeyWrap | null; random?: (n: number) => Buffer; now?: () => number; fileSystem?: InstallKeyFs }

export function createInstallKey(deps: InstallKeyDeps): { ensure(): InstallKeyResult; file: string; remove(): void } {
  const fsx: InstallKeyFs = deps.fileSystem ?? (nodeFs as unknown as InstallKeyFs)
  const random = deps.random ?? randomBytes
  const now = deps.now ?? Date.now
  const file = path.join(deps.dir, INSTALL_KEY_FILE)
  let loaded: InstallIdentity | null = null
  const osProtects = (): boolean => { try { return Boolean(deps.keys?.available()) } catch { return false } }

  function identityFrom(seed: Buffer, wrapped: boolean): InstallIdentity {
    const priv: KeyObject = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: 'der', type: 'pkcs8' })
    const spki = createPublicKey(priv).export({ format: 'der', type: 'spki' })
    const publicKey = b64u(spki.subarray(spki.length - 32))
    const frozen: InstallIdentity = {
      installId: installIdOf(publicKey), publicKey, protected: wrapped,
      sign: (data) => b64u(edSign(null, Buffer.from(data), priv)),
    }
    return frozen
  }

  function write(seed: Buffer, createdAt: string, installId: string): boolean {
    fsx.mkdirSync(deps.dir, { recursive: true })
    const wrapped = osProtects()
    const blob = { v: VERSION, createdAt, installId, ...(wrapped ? { wrapped: deps.keys!.wrap(seed).toString('base64') } : { seed: seed.toString('hex') }) }
    const tmp = `${file}.tmp`
    fsx.writeFileSync(tmp, JSON.stringify(blob), { mode: 0o600 })
    fsx.renameSync(tmp, file)
    return wrapped
  }

  return {
    file,
    /** The install's key, made on the first call; a key that exists but cannot be read is reported, never replaced. */
    ensure() {
      if (loaded) return { state: 'ready', identity: loaded }
      let raw: string | null = null
      try { raw = fsx.readFileSync(file, 'utf8') } catch (e) { if ((e as { code?: string })?.code !== 'ENOENT') return { state: 'unreadable' } }
      if (raw === null) {
        const seed = random(32)
        try {
          const wrapped = write(seed, new Date(now()).toISOString(), identityFrom(seed, false).installId)
          loaded = identityFrom(seed, wrapped)
          return { state: 'ready', identity: loaded, created: true }
        } finally { seed.fill(0) }
      }
      let seed: Buffer | null = null
      try {
        const blob = JSON.parse(raw) as { v?: number; createdAt?: string; wrapped?: string; seed?: string }
        if (blob.v !== VERSION) throw new Error('version')
        let wasWrapped = false
        if (typeof blob.wrapped === 'string') { seed = Buffer.from(deps.keys!.unwrap(Buffer.from(blob.wrapped, 'base64'))); wasWrapped = true }
        else if (typeof blob.seed === 'string' && /^[0-9a-f]{64}$/.test(blob.seed)) seed = Buffer.from(blob.seed, 'hex')
        else throw new Error('empty')
        if (seed.length !== 32) throw new Error('length')
        loaded = identityFrom(seed, wasWrapped)
        if (!wasWrapped && osProtects()) { try { write(seed, blob.createdAt ?? new Date(now()).toISOString(), loaded.installId); loaded = identityFrom(seed, true) } catch { /* stays plain; tried again next run */ } }
        return { state: 'ready', identity: loaded }
      } catch { loaded = null; return { state: 'unreadable' } } finally { seed?.fill(0) }
    },
    remove() { loaded = null; for (const f of [file, `${file}.tmp`]) { try { fsx.rmSync(f, { force: true }) } catch { /* a missing file is the goal */ } } },
  }
}

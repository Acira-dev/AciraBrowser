// SPDX-License-Identifier: AGPL-3.0-only
// Protected replay frames (RP-2, founder decision 17 Nov 2026: full visibility). Pages of built-in sensitive sites (banking, health, payments, ...)
// and of the person's own list ARE recorded, but as protected frames that open only after the person re-verifies at this PC with the same OS gate
// the vault uses (Windows Hello / PIN / Windows password, desktop/passwords/gate.cjs).
//
// Crypto: one X25519 key pair per Acira profile. The PUBLIC half sits in <agent dir>/replay-protected.pub; the PRIVATE half sits in
// <agent dir>/replay-protected.key wrapped by SecretBox (Electron safeStorage: Windows DPAPI, this Windows account only). Each frame is sealed to
// the public key (ECIES: a fresh ephemeral X25519 key, HKDF-SHA256, AES-256-GCM, the run id and frame seq bound as associated data):
//   "ACP1" | ephemeral public key (32) | iv (12) | tag (16) | ciphertext
// So the app can WRITE protected frames at any time without being able to READ them: the private key is unwrapped only after a successful
// verification, kept in memory for a short window (5 minutes, or until the replay / panel closes) and dropped on lock. Deleting a frame file
// deletes its per-frame key material (the ephemeral key is in the file); "Delete all recordings" also rotates the key pair.
//
// Never leaves the device without an unlock: the ordinary frame paths (the panel's frames protocol, readFrame for evidence / remote channels) refuse a
// sealed frame. The only plaintext paths are open() during the unlock window (the panel's replay), an export opener made by a FRESH verification,
// and the approval card's own picture held in memory while that approval is pending (the person is at the screen deciding).

import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, type KeyObject } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SecretBox } from '../contracts'

export const PROTECTED_MAGIC = 'ACP1'
const MAGIC = Buffer.from(PROTECTED_MAGIC, 'latin1')
const EPH = 32
const IV = 12
const TAG = 16
const HEADER = MAGIC.length + EPH + IV + TAG
/** One verification unlocks protected frames for this long (then they lock again). */
export const PROTECTED_UNLOCK_MS = 5 * 60_000
/** The approval card's picture is held in memory at most this long (and only while that approval is pending). */
const HOLD_MS = 30 * 60_000
const HOLD_MAX = 12
export const PROTECTED_KEY_FILES = { pub: 'replay-protected.pub', key: 'replay-protected.key' } as const

/** Why a frame is protected, and the words the locked placeholder uses ("Protected: bank site"). */
export interface FrameProtection {
  why: 'sensitive' | 'your_list'
  label: string
}

export type VerifyResult = { ok: true; method?: string } | { ok: false; code?: string; message?: string }
export type UnlockResult = { ok: true; until: number; method?: string } | { ok: false; code: string; message: string }
export type ExportOpener = { ok: true; method?: string; open: (bytes: Uint8Array, runId: string, seq: number) => Uint8Array | undefined } | { ok: false; code: string; message: string }

/** What the recorder needs: seal a picture, and hold the approval card's picture while the person decides. */
export interface FrameSealer {
  available(): boolean
  seal(runId: string, seq: number, jpeg: Uint8Array): Uint8Array
  holdForApproval?(runId: string, seq: number, jpeg: Uint8Array): void
}

export interface ProtectedReplayDeps {
  /** The agent's data folder (the key pair lives here). */
  dir: string
  /** OS-wrapped storage (DPAPI through Electron safeStorage). Without it nothing can be protected, so sensitive pages are not recorded at all. */
  secretBox?: SecretBox
  /** The vault's OS gate, always a FRESH prompt (gate.ensureFresh). Absent = cannot verify = stays locked. */
  verify?: (purpose: 'view' | 'export') => Promise<VerifyResult>
  now?: () => number
  windowMs?: number
  onError?: (where: string, error: unknown) => void
}

export function isSealedFrame(bytes: Uint8Array | undefined | null): boolean {
  return !!bytes && bytes.length >= HEADER && Buffer.from(bytes.buffer, bytes.byteOffset, MAGIC.length).equals(MAGIC)
}

const aad = (runId: string, seq: number): Buffer => Buffer.from(`${PROTECTED_MAGIC}|${runId}|${seq}`, 'utf8')
const rawX = (key: KeyObject): Buffer => Buffer.from(String((key.export({ format: 'jwk' }) as { x?: string }).x ?? ''), 'base64url')
const B64URL32 = /^[A-Za-z0-9_-]{43}$/

/** What this system can ask the person with (desktop/passwords/gate.cjs), so the sentence names something they can set up. */
const NEEDS = process.platform === 'win32' ? 'on this PC (Windows Hello, PIN or a Windows password is needed)' : process.platform === 'darwin' ? 'on this Mac (Touch ID or a Mac password is needed)' : 'on this computer (a password on your account is needed)'
const NOT = {
  unavailable: { ok: false as const, code: 'unavailable', message: `Protected snapshots can't be opened ${NEEDS}.` },
  failed: { ok: false as const, code: 'failed', message: "Couldn't verify it's you, so nothing was shown." },
  cancelled: { ok: false as const, code: 'cancelled', message: 'Verification was cancelled, so nothing was shown.' },
}

export class ProtectedReplay implements FrameSealer {
  private pub: KeyObject | undefined
  private key: KeyObject | undefined
  private until = 0
  private generation = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly holds = new Map<string, { bytes: Buffer; at: number }>()
  private readonly now: () => number
  private readonly windowMs: number
  /** Set by the runtime: true while an approval that shows this frame waits for the person. */
  isApprovalPending?: (runId: string, seq: number) => boolean
  /** Set by the runtime / shell: told when the window locks (the panel then hides pictures it had). */
  onLock?: () => void

  constructor(private readonly deps: ProtectedReplayDeps) {
    this.now = deps.now ?? Date.now
    const w = Number(deps.windowMs)
    this.windowMs = Number.isFinite(w) && w > 0 ? Math.min(w, 30 * 60_000) : PROTECTED_UNLOCK_MS
  }

  private get files() {
    return { pub: join(this.deps.dir, PROTECTED_KEY_FILES.pub), key: join(this.deps.dir, PROTECTED_KEY_FILES.key) }
  }

  private boxReady(): SecretBox | undefined {
    try {
      const box = this.deps.secretBox
      return box && box.available() ? box : undefined
    } catch {
      return undefined
    }
  }

  /** The public key; made (with its OS-wrapped private half) on first use. Undefined when the OS cannot wrap a key. */
  private publicKey(): KeyObject | undefined {
    if (this.pub) return this.pub
    const box = this.boxReady()
    if (!box) return undefined
    const { pub, key } = this.files
    if (existsSync(key)) {
      try {
        const x = readFileSync(pub, 'utf8').trim()
        if (B64URL32.test(x)) return (this.pub = createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x }, format: 'jwk' }))
      } catch {
        /* the public half is missing: recovered from the wrapped pair below */
      }
      try {
        const pair = JSON.parse(box.decrypt(readFileSync(key, 'utf8').trim())) as { x?: string }
        if (typeof pair.x === 'string' && B64URL32.test(pair.x)) {
          this.writeAtomic(pub, pair.x)
          return (this.pub = createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: pair.x }, format: 'jwk' }))
        }
      } catch (error) {
        this.deps.onError?.('protected.loadKey', error)
      }
      // A key that cannot be read any more (another Windows account, a damaged file): frames sealed to it stay unreadable; new ones get a new pair.
    }
    try {
      const { publicKey, privateKey } = generateKeyPairSync('x25519')
      const jwk = privateKey.export({ format: 'jwk' }) as { x?: string; d?: string }
      if (!jwk.x || !jwk.d) return undefined
      mkdirSync(this.deps.dir, { recursive: true })
      this.writeAtomic(key, box.encrypt(JSON.stringify({ v: 1, x: jwk.x, d: jwk.d })))
      this.writeAtomic(pub, jwk.x)
      return (this.pub = publicKey)
    } catch (error) {
      this.deps.onError?.('protected.makeKey', error)
      return undefined
    }
  }

  private writeAtomic(file: string, text: string): void {
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, text, { mode: 0o600 })
    renameSync(tmp, file)
  }

  /** The private key, unwrapped by the OS. Called ONLY after a successful verification. */
  private loadPrivate(): KeyObject | undefined {
    const box = this.boxReady()
    if (!box) return undefined
    try {
      const pair = JSON.parse(box.decrypt(readFileSync(this.files.key, 'utf8').trim())) as { x?: string; d?: string }
      if (typeof pair.x !== 'string' || typeof pair.d !== 'string' || !B64URL32.test(pair.x) || !B64URL32.test(pair.d)) return undefined
      return createPrivateKey({ key: { kty: 'OKP', crv: 'X25519', x: pair.x, d: pair.d }, format: 'jwk' })
    } catch (error) {
      this.deps.onError?.('protected.unwrap', error)
      return undefined
    }
  }

  /** True when protected frames can be written now (the OS can wrap the key). */
  available(): boolean {
    return Boolean(this.publicKey())
  }

  isSealed(bytes: Uint8Array | undefined | null): boolean {
    return isSealedFrame(bytes)
  }

  /** Seals one picture to the public key. Throws when protection is unavailable (the recorder then does not record the page). */
  seal(runId: string, seq: number, jpeg: Uint8Array): Uint8Array {
    const pub = this.publicKey()
    if (!pub) throw new Error('protected_unavailable')
    const eph = generateKeyPairSync('x25519')
    const ephX = rawX(eph.publicKey)
    const shared = diffieHellman({ privateKey: eph.privateKey, publicKey: pub })
    const key = Buffer.from(hkdfSync('sha256', shared, Buffer.concat([ephX, rawX(pub)]), aad(runId, seq), 32))
    const iv = randomBytes(IV)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(aad(runId, seq))
    const body = Buffer.concat([cipher.update(Buffer.from(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength)), cipher.final()])
    key.fill(0)
    shared.fill(0)
    return Buffer.concat([MAGIC, ephX, iv, cipher.getAuthTag(), body])
  }

  private openWith(priv: KeyObject, bytes: Uint8Array, runId: string, seq: number): Uint8Array {
    if (!isSealedFrame(bytes)) throw new Error('not_protected')
    const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const ephX = buf.subarray(MAGIC.length, MAGIC.length + EPH)
    const iv = buf.subarray(MAGIC.length + EPH, MAGIC.length + EPH + IV)
    const tag = buf.subarray(MAGIC.length + EPH + IV, HEADER)
    const ephPub = createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: Buffer.from(ephX).toString('base64url') }, format: 'jwk' })
    const shared = diffieHellman({ privateKey: priv, publicKey: ephPub })
    const myX = rawX(createPublicKey(priv))
    const key = Buffer.from(hkdfSync('sha256', shared, Buffer.concat([ephX, myX]), aad(runId, seq), 32))
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAAD(aad(runId, seq))
      decipher.setAuthTag(tag)
      return Buffer.concat([decipher.update(buf.subarray(HEADER)), decipher.final()])
    } finally {
      key.fill(0)
      shared.fill(0)
    }
  }

  // ---- the unlock window -----------------------------------------------------------------------------------------------------------

  isUnlocked(): boolean {
    if (this.key && this.now() < this.until) return true
    if (this.key) this.lock()
    return false
  }

  remainingMs(): number {
    return this.isUnlocked() ? Math.max(0, this.until - this.now()) : 0
  }

  /** One fresh OS prompt; on success protected frames open for the window. Failed or cancelled: nothing opens, nothing changes. */
  async unlock(): Promise<UnlockResult> {
    if (!this.deps.verify || !this.available()) return NOT.unavailable
    const epoch = this.generation
    let result: VerifyResult
    try {
      result = await this.deps.verify('view')
    } catch {
      return NOT.failed
    }
    if (!result || result.ok !== true) {
      const code = (result as { code?: string } | undefined)?.code
      return code === 'cancelled' ? NOT.cancelled : code === 'unavailable' ? NOT.unavailable : { ...NOT.failed, ...(code ? { code } : {}) }
    }
    if (epoch !== this.generation) return NOT.cancelled // locked (panel closed) while the prompt was up
    const priv = this.loadPrivate()
    if (!priv) return NOT.unavailable
    this.key = priv
    this.until = this.now() + this.windowMs
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.lock(), this.windowMs)
    ;(this.timer as { unref?: () => void }).unref?.()
    return { ok: true, until: this.until, ...(result.method ? { method: result.method } : {}) }
  }

  /** Locks at once: the private key is dropped. */
  lock(): void {
    const was = Boolean(this.key)
    this.generation += 1
    this.key = undefined
    this.until = 0
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    if (was) {
      try {
        this.onLock?.()
      } catch {
        /* a listener must not keep the key alive */
      }
    }
  }

  /** The picture of a protected frame while unlocked; throws 'locked' otherwise. */
  open(bytes: Uint8Array, runId: string, seq: number): Uint8Array {
    if (!this.isUnlocked() || !this.key) throw new Error('locked')
    return this.openWith(this.key, bytes, runId, seq)
  }

  /**
   * Evidence export: a FRESH verification made for this export (an open view window does not count, the file leaves the PC). The opener holds
   * the private key only as long as the caller keeps it (one export); it does not open the view window.
   */
  async verifyForExport(): Promise<ExportOpener> {
    if (!this.deps.verify || !this.available()) return NOT.unavailable
    let result: VerifyResult
    try {
      result = await this.deps.verify('export')
    } catch {
      return NOT.failed
    }
    if (!result || result.ok !== true) {
      const code = (result as { code?: string } | undefined)?.code
      return code === 'cancelled' ? NOT.cancelled : code === 'unavailable' ? NOT.unavailable : NOT.failed
    }
    const priv = this.loadPrivate()
    if (!priv) return NOT.unavailable
    return {
      ok: true,
      ...(result.method ? { method: result.method } : {}),
      open: (bytes, runId, seq) => {
        try {
          return this.openWith(priv, bytes, runId, seq)
        } catch {
          return undefined
        }
      },
    }
  }

  // ---- the approval card's own picture (the person is at the screen deciding) ------------------------------------------------------

  holdForApproval(runId: string, seq: number, jpeg: Uint8Array): void {
    const now = this.now()
    for (const [k, v] of this.holds) if (now - v.at > HOLD_MS) this.holds.delete(k)
    this.holds.set(`${runId}:${seq}`, { bytes: Buffer.from(jpeg), at: now })
    while (this.holds.size > HOLD_MAX) this.holds.delete(this.holds.keys().next().value as string)
  }

  /** The approval card's picture: only while that approval is pending (a just-taken frame gets a minute for its card to appear). */
  approvalFrame(runId: string, seq: number): Uint8Array | undefined {
    const k = `${runId}:${seq}`
    const hold = this.holds.get(k)
    if (!hold) return undefined
    const age = this.now() - hold.at
    let pending = false
    try {
      pending = this.isApprovalPending?.(runId, seq) === true
    } catch {
      pending = false
    }
    if (age > HOLD_MS || (!pending && age > 60_000)) {
      this.holds.delete(k)
      return undefined
    }
    return pending ? hold.bytes : undefined
  }

  /** The approval of this frame was answered, or the run ended: its picture is no longer held. */
  release(runId: string, seq?: number): void {
    for (const k of [...this.holds.keys()]) if (seq === undefined ? k.startsWith(`${runId}:`) : k === `${runId}:${seq}`) this.holds.delete(k)
  }

  /** "Delete all recordings": lock, forget held pictures and destroy the key pair (any stray copy of a protected frame becomes unreadable). */
  rotate(): void {
    this.lock()
    this.holds.clear()
    this.pub = undefined
    for (const f of [this.files.key, this.files.pub]) {
      try {
        rmSync(f, { force: true })
      } catch (error) {
        this.deps.onError?.('protected.rotate', error)
      }
    }
  }

  dispose(): void {
    this.lock()
    this.holds.clear()
  }
}

export function createProtectedReplay(deps: ProtectedReplayDeps): ProtectedReplay {
  return new ProtectedReplay(deps)
}

// SPDX-License-Identifier: AGPL-3.0-only
// RP-2 (17 Nov 2026): pages of sensitive sites are recorded as PROTECTED frames: sealed at rest to a key the app can use only after the person verifies
// at this PC (the vault's OS gate), shown in place as locked placeholders, opened for a short window, never through the ordinary frame paths, left out of
// an evidence file unless the person verifies for that export, and deleted (with their key material) by retention and deletion like any frame.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, SecretBox } from '../../src/contracts'
import { buildReplayPlan, FlightRecorder, type FrameRow, type RecorderRun } from '../../src/replay'
import { buildEvidenceHtml } from '../../src/replay/evidence'
import { isSealedFrame, PROTECTED_KEY_FILES, PROTECTED_UNLOCK_MS, ProtectedReplay, type VerifyResult } from '../../src/replay/protected'
import { protectedLabelFor, recordingProtectionFor } from '../../src/replay/sensitive-sites'
import { FakeHost, MemStore } from '../runtime/helpers'
import { classifyField } from '../../src/index'

const home: ProfileRef = { profileId: 'prof-a', label: 'A', name: 'Personal', home: true }
const run: RecorderRun = { id: 'run-1', chatId: 'chat-1', home, isLive: () => true, takeoverFor: () => undefined }
const DAY = 24 * 60 * 60 * 1000
const dirs: string[] = []
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'acira-protected-'))
  dirs.push(d)
  return d
}
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

/** Stands in for Electron safeStorage (DPAPI): reversible, but the stored text is not the plain text. */
const box = (available = true): SecretBox => ({
  available: () => available,
  encrypt: (plain) => `box:${Buffer.from(plain, 'utf8').reverse().toString('base64')}`,
  decrypt: (cipher) => Buffer.from(cipher.replace(/^box:/, ''), 'base64').reverse().toString('utf8'),
})

function service(opts: { verify?: VerifyResult | (() => Promise<VerifyResult>); secretBox?: SecretBox; dir?: string } = {}) {
  const calls: string[] = []
  const verify = async (purpose: 'view' | 'export'): Promise<VerifyResult> => {
    calls.push(purpose)
    return typeof opts.verify === 'function' ? opts.verify() : opts.verify ?? { ok: true, method: 'test' }
  }
  const pr = new ProtectedReplay({ dir: opts.dir ?? tmp(), secretBox: opts.secretBox ?? box(), verify, now: () => Date.now() })
  return { pr, calls }
}

const PICTURE = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8])

beforeEach(() => vi.useFakeTimers({ now: 10_000 * DAY }))
afterEach(() => vi.useRealTimers())

describe('which pages are protected', () => {
  it('built-in sensitive sites and the person\'s list are protected (with placeholder words); ordinary pages are not', () => {
    expect(recordingProtectionFor('https://secure.chase.com/statements', [])).toEqual({ why: 'sensitive', label: 'bank site' })
    expect(recordingProtectionFor('https://mychart.example-hospital.org/', [])?.label).toBe('health site')
    expect(recordingProtectionFor('https://news.example/', ['news.example'])).toEqual({ why: 'your_list', label: 'site on your list' })
    expect(recordingProtectionFor('https://news.example/', [])).toBeUndefined()
    expect(recordingProtectionFor('about:blank', [])).toBeUndefined()
    expect(protectedLabelFor('https://www.paypal.com/')).toBe('payment site')
  })
})

describe('sealing at rest', () => {
  it('round-trips only after a verification; tampering, another run or another frame number fail', async () => {
    const { pr } = service()
    const sealed = pr.seal('run-1', 3, PICTURE)
    expect(isSealedFrame(sealed)).toBe(true)
    expect(Buffer.from(sealed).includes(Buffer.from(PICTURE))).toBe(false)
    expect(() => pr.open(sealed, 'run-1', 3)).toThrow('locked')
    expect((await pr.unlock()).ok).toBe(true)
    expect(Buffer.from(pr.open(sealed, 'run-1', 3))).toEqual(Buffer.from(PICTURE))
    const bad = Buffer.from(sealed)
    bad[bad.length - 1] ^= 1
    expect(() => pr.open(bad, 'run-1', 3)).toThrow()
    expect(() => pr.open(sealed, 'run-2', 3)).toThrow()
    expect(() => pr.open(sealed, 'run-1', 4)).toThrow()
  })

  it('the private key is stored only OS-wrapped; writing needs no unlock; without OS protection nothing is sealed', () => {
    const dir = tmp()
    const { pr } = service({ dir })
    pr.seal('run-1', 1, PICTURE)
    const keyText = readFileSync(join(dir, PROTECTED_KEY_FILES.key), 'utf8')
    expect(keyText.startsWith('box:')).toBe(true)
    expect(keyText).not.toMatch(/"d"/)
    expect(pr.isUnlocked()).toBe(false)
    const off = service({ secretBox: box(false) }).pr
    expect(off.available()).toBe(false)
    expect(() => off.seal('run-1', 1, PICTURE)).toThrow()
  })
})

describe('the unlock window', () => {
  it('one verification opens for 5 minutes, then it locks by itself', async () => {
    const { pr, calls } = service()
    const r = await pr.unlock()
    expect(r).toMatchObject({ ok: true, method: 'test' })
    expect(calls).toEqual(['view'])
    expect(pr.remainingMs()).toBe(PROTECTED_UNLOCK_MS)
    vi.advanceTimersByTime(PROTECTED_UNLOCK_MS - 1000)
    expect(pr.isUnlocked()).toBe(true)
    vi.advanceTimersByTime(1000)
    expect(pr.isUnlocked()).toBe(false)
    expect(() => pr.open(pr.seal('run-1', 1, PICTURE), 'run-1', 1)).toThrow('locked')
  })

  it('a failed or cancelled verification opens nothing; a lock while the prompt is up wins', async () => {
    expect(await service({ verify: { ok: false, code: 'cancelled' } }).pr.unlock()).toMatchObject({ ok: false, code: 'cancelled' })
    const failed = service({ verify: { ok: false, code: 'failed' } }).pr
    expect((await failed.unlock()).ok).toBe(false)
    expect(failed.isUnlocked()).toBe(false)
    const thrower = service({ verify: async () => { throw new Error('helper crashed') } }).pr
    expect((await thrower.unlock()).ok).toBe(false)
    let release!: (v: VerifyResult) => void
    const slow = service({ verify: () => new Promise<VerifyResult>((r) => { release = r }) }).pr
    const pending = slow.unlock()
    slow.lock() // the replay closed while Windows Hello was showing
    release({ ok: true })
    expect((await pending).ok).toBe(false)
    expect(slow.isUnlocked()).toBe(false)
  })

  it('lock() drops the key at once and tells listeners', async () => {
    const { pr } = service()
    const onLock = vi.fn()
    pr.onLock = onLock
    await pr.unlock()
    pr.lock()
    expect(pr.isUnlocked()).toBe(false)
    expect(onLock).toHaveBeenCalledTimes(1)
  })
})

describe('the recorder decision', () => {
  function make(opts: { enabled?: boolean; sealer?: boolean } = {}) {
    const host = new FakeHost()
    const store = new MemStore()
    const { pr } = service({ ...(opts.sealer === false ? { secretBox: box(false) } : {}) })
    let pendingSeq: number | undefined
    pr.isApprovalPending = (_runId, seq) => seq === pendingSeq
    const recorder = new FlightRecorder({
      host, store, now: () => Date.now(),
      recordingEnabled: () => opts.enabled ?? true,
      protectionFor: (tabId) => (tabId === 'bank-tab' ? { why: 'sensitive', label: 'bank site' } : undefined),
      protect: pr,
    })
    const bytesOf = (row: FrameRow) => store.frameBytes.get(row.path)!
    return { host, store, recorder, pr, bytesOf, setPending: (s?: number) => { pendingSeq = s } }
  }

  it('a sensitive page is recorded (ticks too), sealed and flagged protected; an ordinary page stays ordinary', async () => {
    const { recorder, bytesOf } = make()
    const tick = await recorder.frame(run, { tabId: 'bank-tab', kind: 'tick' })
    expect(tick?.protected).toEqual({ why: 'sensitive', label: 'bank site' })
    expect(tick?.ephemeral).toBeUndefined()
    expect(isSealedFrame(bytesOf(tick!))).toBe(true)
    const news = await recorder.frame(run, { tabId: 'news-tab', kind: 'tick' })
    expect(news?.protected).toBeUndefined()
    expect(isSealedFrame(bytesOf(news!))).toBe(false)
  })

  it('the approval card\'s picture is shown only while that approval waits; afterwards it is only the sealed frame', async () => {
    const { recorder, pr, bytesOf, setPending } = make()
    const ask = await recorder.frame(run, { tabId: 'bank-tab', kind: 'pre', forApproval: true })
    expect(ask?.protected).toBeTruthy()
    expect(ask?.ephemeral).toBeUndefined() // kept after the decision, as a protected frame
    expect(isSealedFrame(bytesOf(ask!))).toBe(true)
    setPending(ask!.seq)
    expect(pr.approvalFrame('run-1', ask!.seq)?.length).toBeGreaterThan(0)
    setPending(undefined) // answered
    vi.advanceTimersByTime(61_000)
    expect(pr.approvalFrame('run-1', ask!.seq)).toBeUndefined()
    pr.release('run-1')
  })

  it('recording off: only the approval picture, sealed and ephemeral (gone with the run)', async () => {
    const { recorder, bytesOf, store } = make({ enabled: false })
    expect(await recorder.frame(run, { tabId: 'bank-tab', kind: 'tick' })).toBeUndefined()
    const ask = await recorder.frame(run, { tabId: 'bank-tab', kind: 'pre', forApproval: true })
    expect(ask?.ephemeral).toBe(true)
    expect(isSealedFrame(bytesOf(ask!))).toBe(true)
    expect(recorder.dropEphemeral('run-1')).toBe(1)
    expect(store.repo<FrameRow>('frames').list()).toHaveLength(0)
  })

  it('without OS key protection a sensitive page is not recorded at all (never stored in the clear)', async () => {
    const { recorder, bytesOf } = make({ sealer: false })
    expect(await recorder.frame(run, { tabId: 'bank-tab', kind: 'tick' })).toBeUndefined()
    const ask = await recorder.frame(run, { tabId: 'bank-tab', kind: 'pre', forApproval: true })
    expect(ask?.ephemeral).toBe(true) // the card's picture, dropped when the run ends (the earlier behaviour)
    expect(ask?.protected).toBeUndefined()
    expect(isSealedFrame(bytesOf(ask!))).toBe(false)
  })

  it('protected frames keep their place and timing in the replay plan (the panel shows a locked placeholder there)', async () => {
    const { recorder, store } = make()
    await recorder.frame(run, { tabId: 'news-tab', kind: 'tick' })
    vi.advanceTimersByTime(1500)
    await recorder.frame(run, { tabId: 'bank-tab', kind: 'tick' })
    vi.advanceTimersByTime(1500)
    await recorder.frame(run, { tabId: 'news-tab', kind: 'final' })
    const plan = buildReplayPlan({ runId: 'run-1', events: [], frames: store.repo<FrameRow>('frames').list() })
    expect(plan.frames.map((f) => [f.seq, f.tMs, f.protected?.label ?? null])).toEqual([[1, 0, null], [2, 1500, 'bank site'], [3, 3000, null]])
  })

  it('retention and deletion apply to protected frames exactly like the others', async () => {
    const { recorder, store } = make()
    await recorder.frame(run, { tabId: 'bank-tab', kind: 'tick' })
    await recorder.frame(run, { tabId: 'news-tab', kind: 'tick' })
    vi.advanceTimersByTime(15 * DAY)
    expect(recorder.sweep()).toBe(2) // 14-day default
    expect(store.repo<FrameRow>('frames').list()).toHaveLength(0)
    await recorder.frame(run, { tabId: 'bank-tab', kind: 'tick' })
    expect(recorder.deleteRun('run-1')).toBe(1)
    expect(store.repo<FrameRow>('frames').list()).toHaveLength(0)
  })
})

describe('board #2: protection is decided from what the capture can show (before AND after it)', () => {
  const BANK = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x42, 0x41, 0x4e, 0x4b])
  function rig(opts: { during?: (state: { url: string }) => void; urls?: { before?: string; after?: string; navigated?: boolean }; sealer?: boolean; afterThrows?: boolean } = {}) {
    const state = { url: 'https://news.example/article', calls: 0 }
    const store = new MemStore()
    const { pr } = service({ ...(opts.sealer === false ? { secretBox: box(false) } : {}) })
    const host = {
      captureTab: async () => {
        opts.during?.(state)
        const bytes = Buffer.from(BANK)
        if (opts.urls) Object.defineProperty(bytes, 'captureUrls', { value: opts.urls, enumerable: false })
        return bytes
      },
    }
    const recorder = new FlightRecorder({
      host: host as never, store, now: () => Date.now(), recordingEnabled: () => true,
      protectionFor: async () => {
        state.calls += 1
        if (opts.afterThrows && state.calls > 1) throw new Error('tab gone')
        return recordingProtectionFor(state.url, [])
      },
      protectionForUrl: (url) => recordingProtectionFor(url, []),
      protect: pr,
    })
    const stored = (row: FrameRow) => store.frameBytes.get(row.path)!
    return { recorder, stored, store }
  }

  it('a bank page that commits while the capture is in flight is stored PROTECTED and sealed (the board\'s BOARD-REC-1 case)', async () => {
    const { recorder, stored } = rig({ during: (s) => { s.url = 'https://secure.chase.com/accounts/summary' } })
    const row = await recorder.frame(run, { tabId: 't1', kind: 'tick' })
    expect(row?.protected).toEqual({ why: 'sensitive', label: 'bank site' })
    expect(isSealedFrame(stored(row!))).toBe(true)
    expect(Buffer.from(stored(row!)).includes(Buffer.from(BANK))).toBe(false)
  })

  it('the URLs the host saw around the capture count too: either one sensitive = protected', async () => {
    const a = rig({ urls: { before: 'https://news.example/', after: 'https://secure.chase.com/' } })
    expect((await a.recorder.frame(run, { tabId: 't1', kind: 'tick' }))?.protected?.label).toBe('bank site')
    const b = rig({ urls: { before: 'https://mychart.example-hospital.org/', after: 'https://mychart.example-hospital.org/' } })
    expect((await b.recorder.frame(run, { tabId: 't1', kind: 'tick' }))?.protected?.label).toBe('health site')
  })

  it('a page that changed site (or a document that committed) during the capture is protected even between ordinary sites (fail closed)', async () => {
    const moved = rig({ urls: { before: 'https://news.example/', after: 'https://other.example/' } })
    const r1 = await moved.recorder.frame(run, { tabId: 't1', kind: 'tick' })
    expect(r1?.protected).toEqual({ why: 'sensitive', label: 'sensitive site' })
    expect(isSealedFrame(moved.stored(r1!))).toBe(true)
    const nav = rig({ urls: { before: 'https://news.example/a', after: 'https://news.example/a', navigated: true } })
    expect((await nav.recorder.frame(run, { tabId: 't1', kind: 'tick' }))?.protected).toBeTruthy()
    const same = rig({ urls: { before: 'https://news.example/a', after: 'https://news.example/b' } }) // same-document route change on one site
    expect((await same.recorder.frame(run, { tabId: 't1', kind: 'tick' }))?.protected).toBeUndefined()
  })

  it('a check that fails after the capture counts as protected', async () => {
    const { recorder, stored } = rig({ afterThrows: true })
    const row = await recorder.frame(run, { tabId: 't1', kind: 'tick' })
    expect(row?.protected).toBeTruthy()
    expect(isSealedFrame(stored(row!))).toBe(true)
  })

  it('without OS key protection a page that turned sensitive during the capture is not stored (an approval picture stays ephemeral)', async () => {
    const tick = rig({ sealer: false, during: (s) => { s.url = 'https://secure.chase.com/' } })
    expect(await tick.recorder.frame(run, { tabId: 't1', kind: 'tick' })).toBeUndefined()
    expect(tick.store.repo<FrameRow>('frames').list()).toHaveLength(0)
    const ask = rig({ sealer: false, during: (s) => { s.url = 'https://secure.chase.com/' } })
    const row = await ask.recorder.frame(run, { tabId: 't1', kind: 'pre', forApproval: true })
    expect(row?.ephemeral).toBe(true)
  })
})

describe('board #4: the classifier the shell\'s screenshot mask uses (core classifyField, exported for it) flags what the snapshot hides', () => {
  const field = (o: Partial<Parameters<typeof classifyField>[0]>) => ({ tag: 'input', type: 'text', autocomplete: '', id: '', name: '', placeholder: '', ariaLabel: '', labelsText: '', roleAttr: '', isEditable: false, ...o })
  const secret = (o: Partial<Parameters<typeof classifyField>[0]>) => { const c = classifyField(field(o)); return c.isCredentialField || c.isPaymentField || c.isOtpField }
  it('revealed passwords, OTP / PIN / CVC boxes without autocomplete, billing cc-number: masked; ordinary fields: not', () => {
    expect(secret({ id: 'pw', labelsText: 'Password' })).toBe(true) // the eye toggle made it type=text
    expect(secret({ autocomplete: 'current-password' })).toBe(true)
    expect(secret({ name: 'otp' })).toBe(true)
    expect(secret({ ariaLabel: 'PIN' })).toBe(true)
    expect(secret({ labelsText: 'Security code' })).toBe(true)
    expect(secret({ autocomplete: 'billing cc-number' })).toBe(true)
    expect(secret({ name: 'city' })).toBe(false)
    expect(secret({ ariaLabel: 'Nickname' })).toBe(false)
  })
})

describe('"Delete all recordings" destroys the key material', () => {
  it('after rotate() a stray copy of a protected frame can never be opened, and new frames use a new key', async () => {
    const dir = tmp()
    const { pr } = service({ dir })
    const stray = pr.seal('run-1', 1, PICTURE)
    pr.rotate()
    expect(existsSync(join(dir, PROTECTED_KEY_FILES.key))).toBe(false)
    const fresh = pr.seal('run-2', 1, PICTURE) // a new pair is made on demand
    await pr.unlock()
    expect(() => pr.open(stray, 'run-1', 1)).toThrow()
    expect(Buffer.from(pr.open(fresh, 'run-2', 1))).toEqual(Buffer.from(PICTURE))
  })
})

describe('evidence export', () => {
  const rows = (pr: ProtectedReplay): { frames: FrameRow[]; stored: Map<number, Uint8Array> } => {
    const stored = new Map<number, Uint8Array>()
    const frames: FrameRow[] = [1, 2].map((seq) => ({ id: `run-1:${seq}`, runId: 'run-1', chatId: 'chat-1', seq, tabId: 't', at: 10_000 * DAY + seq * 1000, kind: 'post', path: `mem://${seq}`, bytes: 1 }))
    frames[1]!.protected = { why: 'sensitive', label: 'bank site' }
    stored.set(1, PICTURE)
    stored.set(2, pr.seal('run-1', 2, PICTURE))
    return { frames, stored }
  }
  const base = { run: { id: 'run-1', chatId: 'chat-1' }, chatTitle: 'Pay a bill', messages: [], events: [], scrub: (t: string) => t, now: 10_000 * DAY }

  it('without verification protected screenshots are left out, marked in place, and the file says so', () => {
    const { pr } = service()
    const { frames, stored } = rows(pr)
    const file = buildEvidenceHtml({ ...base, frames, readFrame: (_r, seq) => stored.get(seq) })
    expect(file.frames).toBe(1)
    expect(file.protectedLeftOut).toBe(1)
    expect(file.protectedIncluded).toBe(0)
    expect(file.html).toContain('Sensitive: unlock in Acira to view')
    expect(file.html).toContain('bank site')
    expect(file.html).toContain('Not included')
    expect(file.html.match(/data:image\/jpeg/g)).toHaveLength(1)
  })

  it('a reader that hands back the sealed bytes never puts them in the file', () => {
    const { pr } = service()
    const { frames, stored } = rows(pr)
    frames[1]!.protected = undefined // even if the flag were lost, a sealed file is not a picture
    const file = buildEvidenceHtml({ ...base, frames, readFrame: (_r, seq) => stored.get(seq) })
    expect(file.frames).toBe(1)
  })

  it('with a fresh verification for this export they are included and marked; a failed one gives no opener', async () => {
    const { pr, calls } = service()
    const { frames, stored } = rows(pr)
    const opener = await pr.verifyForExport()
    expect(calls).toEqual(['export'])
    expect(opener.ok).toBe(true)
    if (!opener.ok) return
    expect(pr.isUnlocked()).toBe(false) // an export does not open the replay window
    const file = buildEvidenceHtml({ ...base, frames, readFrame: (_r, seq) => stored.get(seq), openProtected: (row) => opener.open(stored.get(row.seq)!, row.runId, row.seq), protectedVerifiedAt: 10_000 * DAY })
    expect(file.frames).toBe(2)
    expect(file.protectedIncluded).toBe(1)
    expect(file.protectedLeftOut).toBe(0)
    expect(file.html).toContain("included because you verified it's you")
    expect((await service({ verify: { ok: false, code: 'cancelled' } }).pr.verifyForExport()).ok).toBe(false)
  })
})

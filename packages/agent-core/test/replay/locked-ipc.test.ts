// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-REC (founder Y, 22 Nov): a recording of a sensitive site opens only after the person proves it is them (the vault's OS gate). Until then the picture's bytes cannot be read
// through ANY channel: replay.get, replay.protectedFrame, recordings.list, the evidence file (audit.export). Deleting never needs the unlock. The unlock ends with lock().
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { RunEvent, SecretBox } from '../../src/contracts'
import { createActivityIpc } from '../../src/audit/activity-ipc'
import { createAuditIpc } from '../../src/audit/audit-ipc'
import { createRecordings } from '../../src/audit/recordings'
import { createChatsIpc } from '../../src/core/chats-ipc'
import { ProtectedReplay, type VerifyResult } from '../../src/replay/protected'
import type { FrameRow } from '../../src/replay/recorder'
import { MemStore } from '../runtime/helpers'

const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
const box: SecretBox = {
  available: () => true,
  encrypt: (plain) => `box:${Buffer.from(plain, 'utf8').reverse().toString('base64')}`,
  decrypt: (cipher) => Buffer.from(cipher.replace(/^box:/, ''), 'base64').reverse().toString('utf8'),
}

/** A recognisable "picture": the bytes of a JPEG header and a tail no other test data contains. */
const PICTURE = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x7a, 0x11, 0x5e, 0xc2, 0x3d, 0x99, 0x41, 0x0b, 0x6f, 0x2e, 0xa7, 0xd4, 0x58, 0x13])
const ORDINARY = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0x03, 0x04])
const b64 = (u: Uint8Array): string => Buffer.from(u).toString('base64')

function world(verify: () => Promise<VerifyResult> = async () => ({ ok: true, method: 'test' }), o: { sealFirst?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'acira-locked-'))
  dirs.push(dir)
  const pr = new ProtectedReplay({ dir, secretBox: box, verify, now: () => Date.now() })
  const store = new MemStore()
  store.repo<Record<string, unknown> & { id: string }>('chats').put({ id: 'c1', title: 'Pay my electricity bill', createdAt: 1, updatedAt: 2, homeProfileId: 'p1' })
  store.repo<Record<string, unknown> & { id: string }>('runs').put({ id: 'r1', chatId: 'c1', state: 'done', startedAt: 1000, endedAt: 9000, homeProfileId: 'p1' })
  store.appendEvent({ runId: 'r1', chatId: 'c1', seq: 1, at: 1100, type: 'run.state', state: 'done' } as RunEvent)
  const sealed = pr.seal('r1', 2, PICTURE)
  const sealedFirst = pr.seal('r1', 1, PICTURE)
  const bytes = new Map<number, Uint8Array>([[1, o.sealFirst ? sealedFirst : ORDINARY], [2, sealed]])
  const frames = store.repo<FrameRow>('frames')
  frames.put({ id: 'r1:1', runId: 'r1', chatId: 'c1', seq: 1, tabId: 't', at: 1200, kind: 'tick', path: 'mem://1', bytes: 8, ...(o.sealFirst ? { protected: { why: 'sensitive', label: 'bank site' } as never } : {}) })
  frames.put({ id: 'r1:2', runId: 'r1', chatId: 'c1', seq: 2, tabId: 't', at: 2200, kind: 'post', path: 'mem://2', bytes: sealed.length, protected: { why: 'sensitive', label: 'bank site' } as never })
  const runtime = { listRuns: () => [], attach: () => () => undefined, deleteChat: () => undefined, tabClaim: () => undefined, emitRunEvent: () => undefined }
  const chats = createChatsIpc({
    store, runtime: runtime as never, listTabs: async () => [], scrub: (t) => t, now: () => 99_000,
    readFrame: (_r, seq) => (seq === 1 && !o.sealFirst ? ORDINARY : undefined), // an ordinary reader never decrypts a sealed frame
    readStoredFrame: (_r, seq) => bytes.get(seq), protectedReplay: pr,
  })
  const activity = createActivityIpc({ store, scrub: (t) => t, rules: () => [], now: () => 99_000, exportRun: async () => ({}) })
  const audit = createAuditIpc({ store, scrub: (t) => t, index: activity.index, rules: () => [], now: () => 99_000 })
  const rec = createRecordings({ store, log: audit.log, retentionDays: () => 14, protectedReplay: pr })
  return { pr, store, chats, rec, audit, sealed: sealed }
}

const P1 = { profileId: 'p1' }
/** Every encoding of the secret picture a reply could carry it in. */
const leaks = (text: string, sealed: Uint8Array): string[] =>
  [['picture base64', b64(PICTURE).slice(4, 20)], ['sealed base64', b64(sealed).slice(0, 24)], ['picture hex', Buffer.from(PICTURE).toString('hex').slice(8, 24)], ['data url', 'data:image/jpeg;base64,/9j/4AB6']].filter(([, needle]) => text.includes(needle!)).map(([name]) => name!)

describe('founder Y: a sensitive recording opens only after the person proves it is them', () => {
  it('while locked, no channel hands out the bytes: replay.get, replay.protectedFrame, recordings.list, the evidence file', async () => {
    const { chats, rec, sealed, pr } = world(undefined, { sealFirst: true })
    expect(pr.isUnlocked()).toBe(false)
    const plan = JSON.stringify(await chats['replay.get']({ runId: 'r1' }, P1))
    expect(plan).toContain('"protected"') // the plan keeps the frame's place, its time and the words "bank site"...
    expect(leaks(plan, sealed)).toEqual([]) // ...and not one byte of the picture
    expect(await chats['replay.protectedFrame']({ runId: 'r1', seq: 2 }, P1)).toEqual({ ok: false, code: 'locked' })
    const list = JSON.stringify(await rec.handlers['recordings.list']({}, P1))
    expect(list).toContain('"locked":true')
    expect(list).not.toContain('"thumb"') // a sealed frame never gets a thumbnail, not even its address
    expect(leaks(list, sealed)).toEqual([])
    const file = (await chats['audit.export']({ runId: 'r1', format: 'html' }, P1)) as { html: string; protectedLeftOut: number; protectedIncluded: number; frames: number }
    expect(file.protectedIncluded).toBe(0)
    expect(file.protectedLeftOut).toBe(2)
    expect(file.frames).toBe(0)
    expect(leaks(file.html, sealed)).toEqual([])
    expect(file.html).toContain('Sensitive: unlock in Acira to view')
  })

  it('a run that went from an ordinary page to a bank shows the ordinary first picture, and the bank frames stay locked', async () => {
    const { chats, rec, sealed } = world()
    const row = ((await rec.handlers['recordings.list']({}, P1)).recordings as Array<{ locked: boolean; thumb?: { seq: number }; protectedFrames: number }>)[0]!
    expect(row).toMatchObject({ locked: false, thumb: { seq: 1 }, protectedFrames: 1 })
    const file = (await chats['audit.export']({ runId: 'r1', format: 'html' }, P1)) as { html: string; protectedLeftOut: number; frames: number }
    expect(file).toMatchObject({ protectedLeftOut: 1, frames: 1 })
    expect(leaks(file.html, sealed)).toEqual([])
  })

  it('the unlock opens that viewing and lock() closes it; one verification is one window', async () => {
    let asked = 0
    const { chats, pr } = world(async () => { asked++; return { ok: true, method: 'test' } })
    expect((await chats['replay.unlock']({ runId: 'r1' }, P1)) as { ok: boolean }).toMatchObject({ ok: true })
    expect(asked).toBe(1)
    const open = (await chats['replay.protectedFrame']({ runId: 'r1', seq: 2 }, P1)) as { ok: boolean; src?: string }
    expect(open.ok).toBe(true)
    expect(open.src).toBe(`data:image/jpeg;base64,${b64(PICTURE)}`)
    await chats['replay.lock']()
    expect(pr.isUnlocked()).toBe(false)
    expect(await chats['replay.protectedFrame']({ runId: 'r1', seq: 2 }, P1)).toEqual({ ok: false, code: 'locked' })
  })

  it('a refused or cancelled verification opens nothing', async () => {
    const { chats } = world(async () => ({ ok: false, code: 'cancelled', message: 'no' }))
    expect((await chats['replay.unlock']({ runId: 'r1' }, P1)) as { ok: boolean }).toMatchObject({ ok: false })
    expect(await chats['replay.protectedFrame']({ runId: 'r1', seq: 2 }, P1)).toEqual({ ok: false, code: 'locked' })
  })

  it('another profile cannot ask for it either', async () => {
    const { chats } = world()
    await expect(chats['replay.unlock']({ runId: 'r1' }, { profileId: 'p2' })).rejects.toThrow(/not_found/)
    await expect(chats['replay.protectedFrame']({ runId: 'r1', seq: 2 }, { profileId: 'p2' })).rejects.toThrow(/not_found/)
  })

  it('Delete never needs the unlock: a locked recording is deleted at once, its sealed file and rows included', async () => {
    const { rec, pr, store } = world(async () => { throw new Error('the delete must not ask for the unlock') })
    const out = await rec.handlers['recordings.delete']({ runIds: ['r1'] }, P1)
    expect(out).toMatchObject({ ok: true, runs: 1, skipped: [] })
    expect(pr.isUnlocked()).toBe(false)
    expect(store.repo<FrameRow>('frames').list({ runId: 'r1' })).toEqual([])
  })
})

// SPDX-License-Identifier: AGPL-3.0-only
// The evidence file: one self-contained HTML page per run. Self-contained (embedded pictures, inline styles, no script run, no network), complete (transcript, steps with decisions
// and rule ids, approvals with their boxed screenshot, receipt), escaped (nothing a page or the model wrote can inject markup) and free of secrets.
import { describe, expect, it } from 'vitest'
import type { ProfileRef, RunEvent } from '../../src/contracts'
import { buildEvidenceHtml, EVIDENCE_LIMITS } from '../../src/replay/evidence'
import type { FrameRow } from '../../src/replay'
import { createChatsIpc } from '../../src/core/chats-ipc'
import { MemStore } from '../runtime/helpers'

const home: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const base = (seq: number) => ({ runId: 'run-1', chatId: 'chat-1', seq, at: Date.UTC(2026, 10, 16, 10, 0, seq) })
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5])
const scrub = (t: string) => t.replace(/sk-[A-Za-z0-9]{10,}/g, '[redacted]')

const events: RunEvent[] = [
  { ...base(1), type: 'run.state', state: 'running' },
  { ...base(2), type: 'step', step: { workerId: 'root', tool: 'navigate', kind: 'navigate', profile: home, summary: 'Browsed shop.example', delivery: 'done', origin: 'https://shop.example', verdict: 'allow', decidedBy: 'rule', ruleIds: ['default.read'] } },
  { ...base(3), type: 'step', step: { workerId: 'w1', tool: 'act', kind: 'click', profile: home, summary: 'Clicked <img src=x onerror=alert(1)> "Place order" sk-ABCDEFGHIJKLMN', delivery: 'unknown', verdict: 'ask', decidedBy: 'user', ruleIds: ['purchase.locked'], actionClass: 'purchase' } },
  { ...base(4), type: 'approval.requested', approval: { id: 'a1', runId: 'run-1', workerId: 'root', principal: { kind: 'agent' }, profile: home, actionClass: 'purchase', tpl: 'approval.purchase', values: { name: 'Place order', amount: '$12.99', cardNumber: '4242424242424242', password: 'hunter2' }, origin: 'https://shop.example', frameSeq: 2, box: { x: 100, y: 50, width: 200, height: 40 }, ruleIds: ['purchase.locked'], whyTpl: 'x', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false } as never },
  { ...base(5), type: 'approval.resolved', id: 'a1', choice: 'allow_once', via: 'phone' },
  { ...base(6), type: 'receipt', receipt: { durationMs: 65_000, steps: 2, approvals: 1, blocked: 0, autoCleared: 1, asked: 1, profilesUsed: [home], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 1 } },
]
const frames: FrameRow[] = [
  { id: 'run-1:1', runId: 'run-1', chatId: 'chat-1', seq: 1, tabId: 't1', at: base(2).at, kind: 'tick', path: 'x', bytes: 9 },
  { id: 'run-1:2', runId: 'run-1', chatId: 'chat-1', seq: 2, tabId: 't1', at: base(4).at, kind: 'pre', path: 'x', bytes: 9, box: { x: 100, y: 50, width: 200, height: 40 }, capture: { imageW: 1000, imageH: 500, cssW: 1000, cssH: 500, dpr: 1, scrollX: 0, scrollY: 0, stable: true } },
  { id: 'run-1:3', runId: 'run-1', chatId: 'chat-1', seq: 3, tabId: 't1', at: base(5).at, kind: 'post', path: 'x', bytes: 9 },
]
const messages = [
  { role: 'user', parts: [{ type: 'text', text: 'Order the usual coffee <script>alert(1)</script>' }] },
  { role: 'assistant', parts: [{ type: 'text', text: 'Done. Your password hunter2 is not shown.' }, { type: 'tool-act' }] },
]

const build = (over: Partial<Parameters<typeof buildEvidenceHtml>[0]> = {}) =>
  buildEvidenceHtml({ run: { id: 'run-1', chatId: 'chat-1', state: 'done', startedAt: base(1).at, endedAt: base(6).at + 60_000, principal: { kind: 'agent' } }, chatTitle: 'Order the usual coffee', messages, events, frames, readFrame: () => JPEG, scrub, now: Date.UTC(2026, 10, 17, 8, 0, 0), appVersion: '0.1.0', ...over })

describe('evidence html', () => {
  it('is one self-contained page: embedded pictures, inline style, no script, no network', () => {
    const f = build()
    expect(f.html.startsWith('<!doctype html>')).toBe(true)
    expect(f.html).toContain("default-src 'none'; img-src data:")
    expect(f.html).not.toMatch(/<script(?![^>]*application\/json)/i)
    expect(f.html).not.toMatch(/(src|href)="https?:/i)
    expect(f.html).not.toMatch(/<link\b/i)
    expect(f.html.match(/data:image\/jpeg;base64,/g)).toHaveLength(3)
    expect(f.frames).toBe(3)
    expect(f.fileName).toBe('acira-evidence-order-the-usual-coffee-2026-11-17.html')
    expect(f.sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('holds the transcript, the steps with decisions and rule ids, the approval with its boxed screenshot and the receipt', () => {
    const f = build()
    expect(f.html).toContain('Order the usual coffee')
    expect(f.html).toContain('Browsed shop.example')
    expect(f.html).toContain('<code>default.read</code>')
    expect(f.html).toContain('<code>purchase.locked</code>')
    expect(f.html).toContain('outcome not confirmed')
    expect(f.html).toContain('Allowed once')
    expect(f.html).toContain('on the phone')
    expect(f.html).toContain('class="box"')
    expect(f.html).toContain('left:10.00%;top:10.00%;width:20.00%;height:8.00%') // 100/1000, 50/500, 200/1000, 40/500
    expect(f.html).toContain('<b>1 min 5 s</b>duration')
    expect(f.html).toMatch(/not confirmed: check the page/)
    expect(f.html).toContain('amount: $12.99')
  })

  it('escapes everything a page or the model could write; nothing becomes markup', () => {
    const f = build()
    expect(f.html).not.toContain('<img src=x')
    expect(f.html).not.toContain('<script>alert(1)')
    expect(f.html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(f.html).toContain('Order the usual coffee &lt;script&gt;alert(1)&lt;/script&gt;')
  })

  it('never holds a secret: key-shaped strings are scrubbed in text and data; card number / password values of an approval are not printed', () => {
    const f = build()
    expect(f.html).not.toContain('sk-ABCDEFGHIJKLMN')
    expect(f.html).toContain('[redacted]')
    expect(f.html).not.toContain('cardNumber: ')
    expect(f.html).not.toContain('password: ')
  })

  it('the hash covers the data block; a different run gives a different hash; the data block cannot close its own script tag', () => {
    const a = build(), b = build({ events: events.slice(0, 3) })
    expect(a.sha256).not.toBe(b.sha256)
    const hostile = build({ events: [...events, { ...base(7), type: 'notice', level: 'info', tpl: '</script><b>x</b>' } as RunEvent] })
    expect(hostile.html.match(/<\/script>/g)).toHaveLength(1)
  })

  it('works for a run with no screenshots, no receipt and no steps, and says so', () => {
    const f = build({ frames: [], events: [], messages: [] })
    expect(f.frames).toBe(0)
    expect(f.html).toContain('No screenshots were kept')
    expect(f.html).toContain('has no receipt')
    expect(f.html).toContain('No steps.')
    expect(f.html).toContain('No messages.')
  })

  it('frames that are gone are skipped; ephemeral approval-only frames count only as the approval picture; caps hold', () => {
    const f = build({ readFrame: (_r, seq) => (seq === 2 ? JPEG : undefined) })
    expect(f.frames).toBe(1)
    const many: FrameRow[] = Array.from({ length: 300 }, (_, i) => ({ id: `run-1:${i + 10}`, runId: 'run-1', chatId: 'chat-1', seq: i + 10, tabId: 't', at: 1, kind: 'tick', path: 'x', bytes: 9 }))
    const big = build({ frames: many, readFrame: () => JPEG })
    expect(big.frames).toBeLessThanOrEqual(EVIDENCE_LIMITS.maxFrames)
    const huge = build({ frames: many, readFrame: () => new Uint8Array(5 * 1024 * 1024) })
    expect(huge.frames).toBe(1) // 6 MB cap (the file stays under the 10 MB the Save dialog accepts)
  })
})

describe('audit.export format html', () => {
  function chats() {
    const store = new MemStore()
    store.repo('chats').put({ id: 'chat-1', title: 'Order the usual coffee', createdAt: 1, updatedAt: 2, homeProfileId: 'p1' } as never)
    store.repo('chats').put({ id: 'chat-b', title: 'Other profile', createdAt: 1, updatedAt: 2, homeProfileId: 'p2' } as never)
    store.repo('runs').put({ id: 'run-1', chatId: 'chat-1', state: 'done', startedAt: 10, endedAt: 20, homeProfileId: 'p1' } as never)
    store.repo('runs').put({ id: 'run-b', chatId: 'chat-b', state: 'done', startedAt: 10, homeProfileId: 'p2' } as never)
    store.repo('messages').put({ id: 'm1', chatId: 'chat-1', ord: 1, ui: messages[0] } as never)
    for (const e of events) store.appendEvent(e)
    for (const f of frames) store.repo('frames').put(f)
    return createChatsIpc({ store, runtime: { listRuns: () => [], attach: () => () => undefined, deleteChat: () => undefined, tabClaim: () => undefined } as never, listTabs: async () => [], scrub, readFrame: () => JPEG, appVersion: '9.9', now: () => Date.UTC(2026, 10, 17) })
  }
  it('returns the file for a run of the asking profile and refuses another profile\'s run', async () => {
    const ipc = chats()
    const out = (await ipc['audit.export']({ runId: 'run-1', format: 'html' }, { profileId: 'p1' })) as { ok: boolean; fileName: string; mediaType: string; html: string; frames: number }
    expect(out).toMatchObject({ ok: true, mediaType: 'text/html', frames: 3 })
    expect(out.html).toContain('Acira 9.9')
    await expect(ipc['audit.export']({ runId: 'run-b', format: 'html' }, { profileId: 'p1' })).rejects.toThrow(/not_found/)
    await expect(ipc['audit.export']({ runId: 'nope', format: 'html' })).rejects.toThrow(/not_found/)
  })
})

// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (runtime area): memory. Every per-run record the run manager keeps (models, failures, waits, early calls, starts, ends) is dropped when the run ends, whatever the end (done, Stop, a failure,
// a start stopped before it registered). Only the finished Run object itself stays for its 5 minutes of late reads, and the records of a chat go when the chat is deleted.
import { describe, expect, it, vi } from 'vitest'
import { makeHarness, scriptedModel, sleep } from './helpers'
import { createChatsIpc } from '../../src/core/chats-ipc'

vi.setConfig({ testTimeout: 30_000 })

const PER_RUN = ['models', 'helperModels', 'turnFailures', 'failureReasons', 'endTags', 'guardRefusals', 'contentStops', 'resumes', 'overflows', 'verifyAsked', 'silentTurns', 'emptyLadders', 'costNotices', 'currentTabs', 'windowTabs', 'localSwitch', 'earlyTurns', 'limitLines', 'verifierAsks', 'verifierOpen', 'startingRuns', 'startingChats', 'finalizing', 'nextReady', 'drives', 'chatActive', 'loopsOpen', 'committedWaiters'] as const

function sizes(rt: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  for (const k of PER_RUN) {
    const v = (rt as Record<string, { size?: number } | undefined>)[k]
    expect(v, `the run manager has no record named ${k}`).toBeDefined()
    out[k] = v!.size ?? -1
  }
  return out
}
const empty = Object.fromEntries(PER_RUN.map((k) => [k, 0]))

describe('per-run records are dropped at the run\'s end', () => {
  it('20 runs that end done, stopped and failed leave no per-run record behind', async () => {
    const sm = scriptedModel([{ text: 'Done.' }])
    const h = makeHarness({ model: sm.model })
    for (let i = 0; i < 8; i++) await h.rt.send({ chatId: `c-done-${i}`, text: `What is ${i} plus ${i}?` })
    await h.rt.idle()
    const hang = scriptedModel([{ text: 'thinking', hang: true }])
    const h2 = makeHarness({ model: hang.model, store: h.store })
    const live = []
    for (let i = 0; i < 6; i++) live.push(await h2.rt.send({ chatId: `c-stop-${i}`, text: 'Think for a long time' }))
    await h2.waitFor(() => hang.calls.length >= 6)
    for (const r of live) h2.rt.stop(r.runId, 'user')
    await h2.rt.idle()
    const h3 = makeHarness({ store: h.store, overrides: { models: async () => ({ ok: false, code: 'no_model', message: 'No AI is set up.' }) as never } })
    for (let i = 0; i < 6; i++) await h3.rt.send({ chatId: `c-fail-${i}`, text: 'Hello' }).catch(() => undefined)
    await h3.rt.idle()
    for (const x of [h, h2, h3]) expect(sizes(x.rt)).toEqual(empty)
    for (const x of [h, h2, h3]) await x.rt.dispose()
  })

  it('a start stopped before it registered (Stop during the safety server check) leaves nothing either', async () => {
    let open!: () => void
    const gate = new Promise<void>((r) => (open = r))
    const h = makeHarness({ overrides: { guardTasks: { begin: async () => { await gate }, end: async () => undefined, receiptOf: () => undefined, cancel: () => undefined } as never } })
    const sending = h.rt.send({ chatId: 'c-starting', text: 'Hello' }).catch(() => undefined)
    await sleep(5)
    h.rt.stopStartsOfChat('c-starting', 'user')
    open()
    await sending
    await h.rt.idle()
    expect(sizes(h.rt)).toEqual(empty)
    await h.rt.dispose()
  })

  it('a deleted chat\'s own records go with it (how often it asked, the rules the person approved in it)', async () => {
    const sm = scriptedModel([{ text: 'Done.' }])
    const h = makeHarness({ model: sm.model })
    const ipc = createChatsIpc({ store: h.store as never, runtime: h.rt as never, listTabs: async () => [], scrub: (t) => t })
    await h.rt.send({ chatId: 'c-gone', text: 'What is two plus two?' })
    await h.rt.idle()
    const rt = h.rt as unknown as { lastAsks: Map<string, number>; chatTaskRules: Map<string, unknown> }
    rt.chatTaskRules.set('c-gone', { rules: [], scope: [], classes: [], at: 1 })
    expect(rt.lastAsks.has('c-gone')).toBe(true)
    await ipc['chats.delete']({ chatId: 'c-gone' })
    expect(rt.lastAsks.has('c-gone')).toBe(false)
    expect(rt.chatTaskRules.has('c-gone')).toBe(false)
    await h.rt.dispose()
  })
})

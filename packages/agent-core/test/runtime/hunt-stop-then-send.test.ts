// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (runtime area), R12, plus guards of the run states around Stop. A message sent right after Stop started the chat's next run at once, while the stopped run was still ending; its loop then
// saved what the person had read AFTER the new message, so the chat was stored as "user 1, user 2, answer 1, answer 2" and a reopened chat no longer showed what the live one did (the stopped answer
// now looked like a reply to the second message, for the person and for the model of every later turn). The next run now waits for the stopped run's last save and committed end (bounded).
import { describe, expect, it, vi } from 'vitest'
import type { RunEvent } from '../../src/contracts'
import { makeHarness, scriptedModel, sleep } from './helpers'

vi.setConfig({ testTimeout: 30_000 })
const saved = (h: ReturnType<typeof makeHarness>, chatId: string) =>
  h.store.repo<any>('messages').list({ chatId }).sort((a: any, b: any) => a.ord - b.ord).map((m: any) => `${m.role[0]}:${(m.ui.parts as any[]).filter((p) => p.type === 'text').map((p) => p.text).join('')}`)
const statesOf = (h: ReturnType<typeof makeHarness>, runId: string) => h.eventsOf('run.state', runId).map((e) => (e as Extract<RunEvent, { type: 'run.state' }>).state)

describe('R12: a message sent right after Stop', () => {
  it('the chat is saved in the order the person saw it: the stopped answer before the new message', async () => {
    const sm = scriptedModel([{ text: 'PARTIAL ONE', hang: true }, { text: 'ANSWER TWO' }])
    const h = makeHarness({ model: sm.model })
    const r = await h.rt.send({ chatId: 'cs', text: 'USER ONE' })
    await h.waitFor(() => sm.calls.length >= 1)
    await sleep(30) // the words are on screen
    h.rt.stop(r.runId, 'user')
    const r2 = await h.rt.send({ chatId: 'cs', text: 'USER TWO' })
    expect(r2.runId).not.toBe(r.runId)
    await h.rt.idle()
    expect(saved(h, 'cs')).toEqual(['u:USER ONE', 'a:PARTIAL ONE', 'u:USER TWO', 'a:ANSWER TWO'])
    // the stopped run had fully ended before the next one started
    const firstEnd = h.events.findIndex((e) => e.type === 'run.state' && e.runId === r.runId && (e as { state: string }).state === 'stopped')
    const nextStart = h.events.findIndex((e) => e.type === 'run.state' && e.runId === r2.runId)
    expect(firstEnd).toBeGreaterThanOrEqual(0)
    expect(nextStart).toBeGreaterThan(firstEnd)
  })

  it('the typed stop phrase, then a new message: the same order', async () => {
    const sm = scriptedModel([{ text: 'PARTIAL ONE', hang: true }, { text: 'ANSWER TWO' }])
    const h = makeHarness({ model: sm.model })
    await h.rt.send({ chatId: 'cs2', text: 'USER ONE' })
    await h.waitFor(() => sm.calls.length >= 1)
    await sleep(30)
    await h.rt.send({ chatId: 'cs2', text: 'stop' })
    await h.rt.send({ chatId: 'cs2', text: 'USER TWO' })
    await h.rt.idle()
    // the stop phrase is saved with the run it stopped (before its closing lines), and the stopped answer comes before the new message
    const rows = saved(h, 'cs2')
    expect(rows.indexOf('a:PARTIAL ONE')).toBeLessThan(rows.indexOf('u:USER TWO'))
    expect(rows.at(-1)).toBe('a:ANSWER TWO')
  })

  it('the model of the next turn reads the stopped answer before the new message', async () => {
    const sm = scriptedModel([{ text: 'PARTIAL ONE', hang: true }, { text: 'ANSWER TWO' }])
    const h = makeHarness({ model: sm.model })
    const r = await h.rt.send({ chatId: 'cs3', text: 'USER ONE' })
    await h.waitFor(() => sm.calls.length >= 1)
    await sleep(30)
    h.rt.stop(r.runId, 'user')
    await h.rt.send({ chatId: 'cs3', text: 'USER TWO' })
    await h.rt.idle()
    const prompt = (sm.calls[1]!.prompt as any[]).map((m) => `${m.role}:${JSON.stringify(m.content)}`).join('\n')
    expect(prompt.indexOf('PARTIAL ONE')).toBeGreaterThanOrEqual(0)
    expect(prompt.indexOf('PARTIAL ONE')).toBeLessThan(prompt.indexOf('USER TWO'))
  })
})

describe('run states around Stop (guards)', () => {
  it('Stop twice is one Stop: one stopping, one stopped, and the second call reports nothing', async () => {
    const sm = scriptedModel([{ text: 'thinking', hang: true }])
    const h = makeHarness({ model: sm.model })
    const r = await h.rt.send({ chatId: 'c-twice', text: 'Think' })
    await h.waitFor(() => sm.calls.length >= 1)
    expect(h.rt.stop(r.runId, 'user')).toBeDefined()
    expect(h.rt.stop(r.runId, 'user')).toBeUndefined()
    await h.rt.idle()
    expect(h.rt.stop(r.runId, 'user')).toBeUndefined()
    const states = statesOf(h, r.runId)
    expect(states.filter((s) => s === 'stopping')).toHaveLength(1)
    expect(states.filter((s) => s === 'stopped')).toHaveLength(1)
    expect(states.at(-1)).toBe('stopped')
  })

  it('after stopping, the state never goes back to a live one, and ends in exactly one terminal state', async () => {
    const sm = scriptedModel([{ text: 'a', hang: true }])
    const h = makeHarness({ model: sm.model })
    const r = await h.rt.send({ chatId: 'c-mono', text: 'Think' })
    await h.waitFor(() => sm.calls.length >= 1)
    h.rt.stop(r.runId, 'user')
    await h.rt.idle()
    const states = statesOf(h, r.runId)
    const at = states.indexOf('stopping')
    expect(at).toBeGreaterThanOrEqual(0)
    for (const s of states.slice(at + 1)) expect(['stopping', 'stopped']).toContain(s)
    expect(states.filter((s) => ['done', 'stopped', 'error', 'interrupted'].includes(s))).toEqual(['stopped'])
    expect(h.store.repo<any>('runs').get(r.runId)?.state).toBe('stopped')
  })

  it('a run that ends on its own (done): the next message starts at once, the chat keeps its order', async () => {
    const sm = scriptedModel([{ text: 'ANSWER ONE' }, { text: 'ANSWER TWO' }])
    const h = makeHarness({ model: sm.model })
    await h.rt.send({ chatId: 'c-done', text: 'USER ONE' })
    await h.rt.idle()
    await h.rt.send({ chatId: 'c-done', text: 'USER TWO' })
    await h.rt.idle()
    expect(saved(h, 'c-done')).toEqual(['u:USER ONE', 'a:ANSWER ONE', 'u:USER TWO', 'a:ANSWER TWO'])
  })

  it('Stop of another chat never holds this chat\'s message', async () => {
    const sm = scriptedModel([{ text: 'x', hang: true }, { text: 'quick answer' }])
    const h = makeHarness({ model: sm.model })
    const a = await h.rt.send({ chatId: 'c-a', text: 'Think' })
    await h.waitFor(() => sm.calls.length >= 1)
    h.rt.stop(a.runId, 'user')
    const t0 = Date.now()
    const b = await h.rt.send({ chatId: 'c-b', text: 'Hello' })
    expect(b.queued).toBe(false)
    expect(Date.now() - t0).toBeLessThan(500)
    await h.rt.idle()
  })
})

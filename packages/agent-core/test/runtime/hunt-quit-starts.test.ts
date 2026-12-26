// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (runtime area), R9, plus guards of quit. Quit (`dispose`) stops every task (Stop all) and waits a moment for them to end, but nothing refused a start after that: a message, a schedule, an
// outside app's request or a hosted coding agent arriving while the app was closing started a task that nothing stopped (its model was called). A start is refused once quit has begun, also one that was
// waiting for the chat's previous start when quit came.
import { describe, expect, it, vi } from 'vitest'
import { makeHarness, scriptedModel, sleep } from './helpers'

vi.setConfig({ testTimeout: 30_000 })
const codeOf = async (p: Promise<unknown>): Promise<string> => p.then(() => 'started', (e: { code?: string }) => e.code ?? 'error')

describe('R9: nothing starts once quit has begun', () => {
  it('a message, a scheduled start and a hosted coding agent after quit are refused, and the model is never asked', async () => {
    const sm = scriptedModel([{ text: 'ok' }])
    const h = makeHarness({ model: sm.model })
    await h.rt.dispose()
    expect(await codeOf(h.rt.send({ chatId: 'c-late', text: 'Hello after quit' }))).toBe('start_stopped')
    expect(await codeOf(h.rt.startRun({ principal: { kind: 'schedule', scheduleId: 's1' }, prompt: 'Scheduled task', profileId: 'p' } as never))).toBe('start_stopped')
    expect(await codeOf(h.rt.startExternalRun({ principal: { kind: 'agent', chatId: 'c-code' }, title: 'Coding agent', origins: [], allowActions: true, hosted: { text: 'Fix it', chatId: 'c-code' }, own: true }))).toBe('start_stopped')
    await sleep(50)
    expect(sm.calls).toHaveLength(0)
    expect(h.rt.listRuns()).toHaveLength(0)
    expect(h.store.repo('chats').get('c-late')).toBeUndefined()
  })

  it('a second message that was waiting for its chat\'s first start when quit came does not start after it', async () => {
    let open!: () => void
    const gate = new Promise<void>((r) => (open = r))
    const sm = scriptedModel([{ text: 'ok' }])
    const h = makeHarness({ model: sm.model, overrides: { guardTasks: { begin: async () => { await gate }, end: async () => undefined, receiptOf: () => undefined, cancel: () => undefined } as never } })
    const first = codeOf(h.rt.send({ chatId: 'c-two', text: 'First message' }))
    await sleep(5)
    const second = codeOf(h.rt.send({ chatId: 'c-two', text: 'Second message' })) // waits for the first start
    await sleep(5)
    const quitting = h.rt.dispose()
    open()
    await quitting
    expect(await first).toBe('start_stopped')
    expect(await second).toBe('start_stopped')
    await sleep(50)
    expect(sm.calls).toHaveLength(0)
  })

  it('guard: quit stops a live task (shutdown) and returns once it has ended', async () => {
    const sm = scriptedModel([{ text: 'still thinking', hang: true }])
    const h = makeHarness({ model: sm.model })
    const r = await h.rt.send({ chatId: 'c-live', text: 'Think about it' })
    await h.waitFor(() => sm.calls.length >= 1)
    await h.rt.dispose()
    expect(String(h.rt.getRun(r.runId)?.state)).toBe('stopped')
    expect(h.eventsOf('run.state', r.runId).some((e) => (e as { reason?: string }).reason === 'shutdown')).toBe(true)
  })

  it('guard: quit twice is one quit', async () => {
    const h = makeHarness()
    await Promise.all([h.rt.dispose(), h.rt.dispose()])
    await h.rt.dispose()
    expect(await codeOf(h.rt.send({ chatId: 'c-x', text: 'hi' }))).toBe('start_stopped')
  })
})

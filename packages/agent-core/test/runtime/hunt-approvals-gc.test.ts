// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (runtime area), R4, plus guards of late and double answers. An answered approval is freed from memory 10 minutes after it ends (gc), but a GRANTED one that was then cancelled (Stop or the run's
// end: every run end calls cancelRun), withdrawn (a site removed, a tab closed) or made stale (the page changed) never got a time to be freed: it stayed, with its whole Run object, until the app quit.
import { afterEach, describe, expect, it } from 'vitest'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from './helpers'

const idleAgent = () => fakeAgentFactory((opts) => new Promise<void>((resolve) => { if (opts.signal?.aborted) return resolve(); opts.signal?.addEventListener('abort', () => resolve(), { once: true }) }))
const MIN = 60_000

let harnesses: Harness[] = []
afterEach(async () => { for (const h of harnesses) await h.rt.dispose(); harnesses = [] })

async function setup() {
  const clock = { t: 1_800_000_000_000 }
  const h = makeHarness({ agent: idleAgent(), overrides: { now: () => clock.t } })
  harnesses.push(h)
  const { run } = await startIdleAgentRun(h, { chatId: 'chat-gc', text: 'Use shop.test please' })
  const ask = (tabId = 'tab-x') => h.rt.approvals.request(run, { workerId: 'root', tool: 'act', origin: 'https://shop.test', tabId, digest: `d-${Math.random()}`, choices: ['allow_once', 'deny'], summary: 'Click Buy' } as never, run.abort.signal)
  const held = (id: string) => (h.rt.approvals as unknown as { entries: Map<string, unknown> }).entries.has(id)
  return { h, run, clock, ask, held }
}

describe('R4: a grant that is never used is freed like any answered question', () => {
  it('granted, then the run stops before the step uses it: freed by the gc after its time', async () => {
    const { h, run, clock, ask, held } = await setup()
    void ask()
    const [q] = h.rt.approvals.pending(run.id)
    expect(h.rt.answerApproval({ id: q!.id, choice: 'allow_once', via: 'panel' })).toMatchObject({ ok: true })
    h.rt.stop(run.id, 'user')
    await h.rt.idle()
    expect(h.rt.approvals.statusOf(q!.id)).toBe('cancelled')
    clock.t += 11 * MIN
    h.rt.approvals.gc()
    expect(held(q!.id)).toBe(false)
    // a late answer after it is freed still reads as closed (from its stored row), never as unknown or granted
    expect(h.rt.answerApproval({ id: q!.id, choice: 'allow_once', via: 'panel' })).toMatchObject({ ok: false, status: 'cancelled' })
  })

  it('granted, then the page changed (invalidate): freed after its time', async () => {
    const { h, run, clock, ask, held } = await setup()
    void ask()
    const [q] = h.rt.approvals.pending(run.id)
    h.rt.answerApproval({ id: q!.id, choice: 'allow_once', via: 'panel' })
    h.rt.approvals.invalidate(q!.id)
    expect(h.rt.approvals.consume(q!.id)).toBe(false)
    clock.t += 11 * MIN
    h.rt.approvals.gc()
    expect(held(q!.id)).toBe(false)
  })

  it('granted, then its tab closed or its site withdrawn: freed after its time', async () => {
    const { h, run, clock, ask, held } = await setup()
    void ask('tab-a')
    void ask('tab-b')
    const [a, b] = h.rt.approvals.pending(run.id)
    h.rt.answerApproval({ id: a!.id, choice: 'allow_once', via: 'panel' })
    h.rt.answerApproval({ id: b!.id, choice: 'allow_once', via: 'panel' })
    h.rt.approvals.withdrawTab('tab-a')
    h.rt.approvals.withdraw(run.id, (r) => r.tabId === 'tab-b')
    expect([h.rt.approvals.consume(a!.id), h.rt.approvals.consume(b!.id)]).toEqual([false, false])
    clock.t += 11 * MIN
    h.rt.approvals.gc()
    expect([held(a!.id), held(b!.id)]).toEqual([false, false])
  })

  it('guard: an entry is kept for its 10 minutes (a late answer is told apart from an unknown id), and a granted one still waiting to be used is never freed', async () => {
    const { h, run, clock, ask, held } = await setup()
    void ask('tab-1')
    void ask('tab-2')
    const [used, waiting] = h.rt.approvals.pending(run.id)
    h.rt.answerApproval({ id: used!.id, choice: 'deny', via: 'panel' })
    h.rt.answerApproval({ id: waiting!.id, choice: 'allow_once', via: 'panel' })
    clock.t += 5 * MIN
    h.rt.approvals.gc()
    expect(held(used!.id)).toBe(true)
    clock.t += 6 * 60 * MIN
    h.rt.approvals.gc()
    expect(held(used!.id)).toBe(false)
    expect(held(waiting!.id)).toBe(true) // granted and not used yet: the step that waits for it can still run
    expect(h.rt.approvals.consume(waiting!.id)).toBe(true)
  })
})

describe('approvals answered late or twice (guards)', () => {
  it('the first answer wins; a second, a different one, or one from the phone is refused and changes nothing', async () => {
    const { h, run, ask } = await setup()
    const p = ask()
    const [q] = h.rt.approvals.pending(run.id)
    expect(h.rt.answerApproval({ id: q!.id, choice: 'deny', via: 'panel' })).toMatchObject({ ok: true })
    expect(h.rt.answerApproval({ id: q!.id, choice: 'allow_once', via: 'phone' })).toMatchObject({ ok: false, status: 'already_answered' })
    expect(h.rt.answerApproval({ id: q!.id, choice: 'deny', via: 'panel' })).toMatchObject({ ok: false, status: 'already_answered' })
    expect(await p).toMatchObject({ kind: 'denied' })
    expect(h.rt.approvals.statusOf(q!.id)).toBe('denied')
  })

  it('an answer after the question expired never grants, even before the timer ran (a busy event loop)', async () => {
    const { h, run, clock, ask } = await setup()
    const p = ask()
    const [q] = h.rt.approvals.pending(run.id)
    clock.t += 60 * MIN
    expect(h.rt.answerApproval({ id: q!.id, choice: 'allow_once', via: 'panel' })).toMatchObject({ ok: false, status: 'expired' })
    expect(await p).toMatchObject({ kind: 'expired' })
  })

  it('a granted approval is used once: a second consume is refused', async () => {
    const { h, run, ask } = await setup()
    void ask()
    const [q] = h.rt.approvals.pending(run.id)
    h.rt.answerApproval({ id: q!.id, choice: 'allow_once', via: 'panel' })
    expect(h.rt.approvals.consume(q!.id)).toBe(true)
    expect(h.rt.approvals.consume(q!.id)).toBe(false)
  })

  it('an answer after Stop is refused as closed, and the run\'s wait count is back to zero', async () => {
    const { h, run, ask } = await setup()
    const p = ask()
    const [q] = h.rt.approvals.pending(run.id)
    expect(run.blockers.approvals).toBe(1)
    h.rt.stop(run.id, 'user')
    expect(await p).toMatchObject({ kind: 'cancelled' })
    expect(run.blockers.approvals).toBe(0)
    expect(h.rt.answerApproval({ id: q!.id, choice: 'allow_once', via: 'panel' })).toMatchObject({ ok: false, status: 'cancelled' })
    await h.rt.idle()
  })

  it('an unknown id and a made-up channel are refused', async () => {
    const { h } = await setup()
    expect(h.rt.answerApproval({ id: 'apr_nothing', choice: 'allow_once', via: 'panel' })).toMatchObject({ ok: false, status: 'not_found' })
    expect(h.rt.answerApproval({ id: 'apr_nothing', choice: 'allow_once', via: 'mcp' as never })).toMatchObject({ ok: false, status: 'not_allowed' })
  })
})

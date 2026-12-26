// SPDX-License-Identifier: AGPL-3.0-only
// RULED 25 Dec 2026 (review round, findings 4, 7, 8 and 11): how a run ended when it neither finished nor was stopped by the person is decided ONCE (runtime/end-why.ts endingOf), stands on the run's last
// state event, and is read from there by the stored chat row, the schedule's History, the notices (desktop/agent/waits.cjs), the Audit log and the replay. Before, each of them had its own list and they disagreed:
// a run cut short after repeated failed steps was "Paused at a limit" in the chats and "Finished" in History and in the notice, and the replay said "You pressed Stop" for a stop nobody pressed.
import { afterEach, describe, expect, it } from 'vitest'
import type { RunEvent } from '../../src/contracts'
import { createActivityIpc } from '../../src/audit/activity-ipc'
import { createAuditIpc } from '../../src/audit/audit-ipc'
import type { AuditRow } from '../../src/audit/audit-log'
import { AWAY_RULE } from '../../src/guard/step-answer'
import { endedAs, endingOf } from '../../src/runtime/end-why'
import { buildReplay } from '../../src/runtime/replay-of'
import { NO_CHECK } from '../../src/runtime/unattended'
import { fakeAgentFactory, type Harness, makeHarness, MemStore, startIdleAgentRun } from './helpers'

let hs: Harness[] = []
afterEach(async () => { for (const x of hs) await x.rt.dispose(); hs = [] })
/** a run whose agent waits until it is told to end (or is stopped) */
async function run(kind: 'agent' | 'schedule' = 'agent') {
  let finish: (() => void) | undefined
  const h = makeHarness({ agent: fakeAgentFactory((opts) => new Promise<void>((resolve) => { finish = resolve; opts.signal?.addEventListener('abort', () => resolve(), { once: true }) })) })
  hs.push(h)
  const { run: r } = await startIdleAgentRun(h, { chatId: 'c1', text: 'Read shop.test' })
  if (kind === 'schedule') (r as unknown as { principal: unknown }).principal = { kind: 'schedule', scheduleId: 's1' }
  const last = () => h.store.events(r.id).filter((e): e is Extract<RunEvent, { type: 'run.state' }> => e.type === 'run.state').at(-1)!
  const ended = (state: string) => h.waitFor(() => last()?.state === state, 5000)
  return { h, run: r, finish: async () => { await h.waitFor(() => !!finish, 5000); finish!() }, last, ended, row: () => h.store.repo<{ id: string; ended?: string }>('runs').get(r.id) }
}

describe('the one decision', () => {
  it.each([
    [{ state: 'stopped', stopReason: 'needs_you' }, { as: 'needs_you' }],
    [{ state: 'stopped', stopReason: NO_CHECK }, { as: 'away' }],
    [{ state: 'stopped', stopReason: 'guard_credits_out' }, { as: 'limit', limit: 'plan' }],
    [{ state: 'stopped', stopReason: 'guard_ceiling' }, { as: 'limit', limit: 'long' }],
    [{ state: 'done', budgetStop: 'max_steps' }, { as: 'limit', limit: 'long' }],
    [{ state: 'done', budgetStop: 'max_daily_cost' }, { as: 'limit', limit: 'cost' }],
    [{ state: 'done', budgetStop: 'guard_errors' }, { as: 'limit', limit: 'stuck' }],
    [{ state: 'done', budgetStop: 'guard_no_effect' }, { as: 'limit', limit: 'stuck' }],
    // what must not change: finished is finished, the tab limit ends nothing, the person's own Stop is theirs, an error is an error
    [{ state: 'done' }, undefined],
    [{ state: 'done', budgetStop: 'max_tabs' }, undefined],
    [{ state: 'stopped', stopReason: 'user' }, undefined],
    [{ state: 'stopped' }, undefined],
    [{ state: 'running', budgetStop: 'max_steps' }, undefined],
    [{ state: 'error', stopReason: 'needs_you' }, undefined],
  ] as const)('%j -> %j', (input, out) => {
    expect(endingOf(input as never)).toEqual(out)
    expect(endedAs(input as never)).toBe(out?.as)
  })
})

describe('it stands on the last state event and on the stored row', () => {
  it('a run cut short after repeated failed steps', async () => {
    const r = await run()
    r.run.budgetStop = 'guard_errors'
    await r.finish()
    await r.ended('done')
    expect(r.last().ended).toEqual({ as: 'limit', limit: 'stuck' })
    await r.h.waitFor(() => r.row()?.ended === 'limit', 2000)
  })
  it('credits used up: a limit; the person\'s own Stop: nothing', async () => {
    const a = await run()
    a.h.rt.stop(a.run.id, 'guard_credits_out')
    await a.ended('stopped')
    expect(a.last().ended).toEqual({ as: 'limit', limit: 'plan' })
    const b = await run()
    b.h.rt.stop(b.run.id, 'user')
    await b.ended('stopped')
    expect(b.last()).not.toHaveProperty('ended')
    expect(b.row()).not.toHaveProperty('ended')
  })
  it('a run that finished carries nothing', async () => {
    const r = await run()
    await r.finish()
    await r.ended('done')
    expect(r.last()).not.toHaveProperty('ended')
  })
})

describe('finding 11: a step held only because the safety check is away', () => {
  it('the run stops there with its own reason, not "needs you"; the step row and its words say the check could not be reached', async () => {
    const r = await run('schedule')
    void r.h.rt.approvals.request(r.run, { workerId: 'root', profile: r.run.home, actionClass: 'click', origin: 'https://shop.test', ruleIds: [AWAY_RULE], tpl: 'approval.click', values: {}, choices: [] } as never, new AbortController().signal)
    await r.ended('stopped')
    expect(r.last().ended).toEqual({ as: 'away' })
    const stopping = r.h.store.events(r.run.id).find((e) => e.type === 'run.state' && e.state === 'stopping') as { reason?: string }
    expect(stopping.reason).toBe(NO_CHECK)
    const step = r.h.store.events(r.run.id).filter((e): e is Extract<RunEvent, { type: 'step' }> => e.type === 'step').at(-1)!.step
    expect(step.ruleIds).toContain(AWAY_RULE)
    expect(step.summary).toMatch(/safety check could not be reached/)
    expect(step.summary).not.toMatch(/your OK/)
    await r.h.waitFor(() => r.row()?.ended === 'away', 2000)
  })
  it('a step that needs the person anyway (another rule asks too) is still "needs you"', async () => {
    const r = await run('schedule')
    void r.h.rt.approvals.request(r.run, { workerId: 'root', profile: r.run.home, actionClass: 'submit_form', origin: 'https://shop.test', ruleIds: [AWAY_RULE, 'default.ask_first.submit_form'], tpl: 'approval.submit_form', values: {}, choices: [] } as never, new AbortController().signal)
    await r.ended('stopped')
    expect(r.last().ended).toEqual({ as: 'needs_you' })
  })
})

const base = { runId: 'r1', chatId: 'c1' }
const ev = (seq: number, e: Record<string, unknown>): RunEvent => ({ ...base, seq, at: 10_000 + seq * 1000, ...e }) as RunEvent
const START = ev(1, { type: 'run.state', state: 'running' })
const stopped = (reason?: string, ended?: unknown) => [START, ev(2, { type: 'run.state', state: 'stopping', ...(reason ? { reason } : {}) }), ev(3, { type: 'run.state', state: 'stopped', ...(ended ? { ended } : {}) })]

describe('finding 4: the replay\'s end marker carries the reason and the limit', () => {
  /** as the app builds it (runtime/replay-of.ts) */
  const ends = (events: RunEvent[]) => buildReplay({ events: () => events, repo: () => ({ get: () => undefined, list: () => [] }) } as never, 'r1').markers.filter((m) => m.kind === 'stop' || m.kind === 'run').map((m) => ({ tpl: m.tpl, values: m.values }))
  it.each([
    ['needs you', stopped('needs_you', { as: 'needs_you' }), 'replay.run.stopped', { end: 'needs_you' }],
    ['the safety check was away', stopped(NO_CHECK, { as: 'away' }), 'replay.run.stopped', { end: 'away' }],
    ['the credits', stopped('guard_credits_out', { as: 'limit', limit: 'plan' }), 'replay.run.stopped', { end: 'limit', limit: 'plan' }],
    ['a time limit', [START, ev(2, { type: 'run.state', state: 'done', ended: { as: 'limit', limit: 'long' } })], 'replay.run.done', { end: 'limit', limit: 'long' }],
    ['another stop of Acira\'s own', stopped('network_restart'), 'replay.run.stopped', { end: 'acira' }],
    // recordings made before the reason stood on the last event
    ['an older recording: needs you', stopped('needs_you'), 'replay.run.stopped', { end: 'needs_you' }],
    ['an older recording: a limit', [START, ev(2, { type: 'notice', level: 'warn', tpl: 'notice.budget', values: { limit: 'max_steps' } }), ev(3, { type: 'run.state', state: 'done' })], 'replay.run.done', { end: 'limit', limit: 'long' }],
  ])('%s: one end marker, and no "Stop was pressed" marker', (_name, events, tpl, values) => {
    expect(ends(events)).toEqual([{ tpl, values }])
  })
  it('the person\'s own Stop reads as before: pressed, then stopped; a finished run is finished', () => {
    expect(ends(stopped('user'))).toEqual([{ tpl: 'replay.run.stopping', values: undefined }, { tpl: 'replay.run.stopped', values: undefined }])
    expect(ends(stopped())).toEqual([{ tpl: 'replay.run.stopping', values: undefined }, { tpl: 'replay.run.stopped', values: undefined }])
    // the emergency Stop (tray, shortcut, phone) is the person's press too; the organisation's is not
    expect(ends(stopped('kill:tray')).map((m) => m.tpl)).toEqual(['replay.run.stopping', 'replay.run.stopped'])
    expect(ends(stopped('kill:managed'))).toEqual([{ tpl: 'replay.run.stopped', values: { end: 'acira' } }])
    expect(ends([START, ev(2, { type: 'run.state', state: 'done' })])).toEqual([{ tpl: 'replay.run.done', values: undefined }])
  })
})

describe('finding 7: the Audit log', () => {
  const said = async (events: RunEvent[]) => {
    const store = new MemStore()
    store.repo<{ id: string }>('chats').put({ id: 'c1', title: 'T', createdAt: 1, updatedAt: 1, homeProfileId: 'p1' } as never)
    store.repo<{ id: string }>('runs').put({ id: 'r1', chatId: 'c1', state: 'done', startedAt: 10_000, endedAt: 20_000, homeProfileId: 'p1', posture: 'ask_first', principal: { kind: 'agent', chatId: 'c1' } } as never)
    for (const e of events) store.appendEvent(e)
    const common = { store, scrub: (t: string) => t, rules: () => [], now: () => 30_000 }
    const audit = createAuditIpc({ ...common, index: createActivityIpc(common as never).index } as never)
    const out = (await audit.handlers['audit.steps']!({ runId: 'r1' })) as unknown as { rows: AuditRow[] }
    return out.rows.filter((r) => r.kind === 'stop' || r.kind === 'run.ended').map((r) => [r.sentence, r.actor.kind])
  }
  it('a limit is never "The task finished", and nobody "pressed" Stop', async () => {
    expect(await said([START, ev(2, { type: 'run.state', state: 'done', ended: { as: 'limit', limit: 'long' } })])).toEqual([['The task paused at a limit', 'system']])
    expect(await said([START, ev(2, { type: 'run.state', state: 'done', ended: { as: 'limit', limit: 'stuck' } })])).toEqual([['The task stopped early because its steps kept failing', 'system']])
    expect(await said([START, ev(2, { type: 'notice', level: 'warn', tpl: 'notice.budget', values: { limit: 'max_steps' } }), ev(3, { type: 'run.state', state: 'done' })])).toEqual([['The task paused at a limit', 'system']])
    expect(await said(stopped('guard_credits_out', { as: 'limit', limit: 'plan' }))).toEqual([['The task paused at a limit', 'system'], ['The task stopped', 'system']])
    expect((await said(stopped(NO_CHECK, { as: 'away' })))[0]).toEqual(["Acira's safety check could not be reached, so the task stopped before a step it could not check", 'system'])
    expect((await said(stopped('network_unproven')))[0]).toEqual(['The task stopped', 'system'])
  })
  it('what must not change: a finished task is finished; the person\'s Stop was pressed by them', async () => {
    expect(await said([START, ev(2, { type: 'run.state', state: 'done' })])).toEqual([['The task finished', 'system']])
    expect((await said(stopped('user')))[0]).toEqual(['Stop was pressed', 'person'])
    expect((await said(stopped()))[0]).toEqual(['Stop was pressed', 'person'])
  })
})

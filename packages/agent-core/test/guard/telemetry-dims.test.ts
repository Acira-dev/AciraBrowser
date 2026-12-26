// SPDX-License-Identifier: AGPL-3.0-only
// TELEM3 (G): richer content-free dimensions for later analysis. On a question: the kind of control, the tool kind, where in the task (third), a repeat of an earlier question (and its answer), what the run did next, whether the step
// went through after an Allow. On a block: what the run did next. On the task: plan kind, app version, platform, attended or scheduled, how many distinct listed domains asked, the longest wait for the person. Closed words and
// buckets only. Not here (the run cannot know them exactly): the interface language, a quarantine case's facts / investigator / site class (the case summary has none of them). Failing-first.
import { describe, expect, it } from 'vitest'
import type { RunEvent } from '../../src/contracts'
import { collectReport, emptyHealth, type CollectInput } from '../../src/guard/telemetry/collect'
import { validateReport } from '../../src/guard/telemetry/schema'
import { etldPlusOne } from '../../src/runtime/util'

let seq = 0
const T0 = 1_700_000_000_000
const ev = (at: number, e: Record<string, unknown>): RunEvent => ({ runId: 'run-1', chatId: 'chat-1', seq: ++seq, at: T0 + at, ...e }) as unknown as RunEvent
const step = (at: number, extra: Record<string, unknown> = {}): RunEvent =>
  ev(at, { type: 'step', step: { workerId: 'root', tool: 'click', kind: 'click', profile: { id: 'p', name: 'Pat' }, actionClass: 'read', verdict: 'allow', decidedBy: 'rule', ruleIds: ['default.read'], summary: 'x', delivery: 'done', origin: 'https://other.example', ...extra } })
const asked = (at: number, id: string, extra: Record<string, unknown> = {}): RunEvent =>
  ev(at, { type: 'approval.requested', approval: { id, runId: 'run-1', workerId: 'root', principal: { kind: 'agent' }, profile: { id: 'p', name: 'Pat' }, actionClass: 'submit_form', tpl: 't', values: {}, origin: 'https://nodejs.org/x', ruleIds: ['default.submit'], whyTpl: 'w', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false, ...extra } })
const resolved = (at: number, id: string, choice = 'allow_once'): RunEvent => ev(at, { type: 'approval.resolved', id, choice, via: 'panel' })
const state = (at: number, s: string): RunEvent => ev(at, { type: 'run.state', state: s })
const run = (events: RunEvent[], more: Partial<CollectInput> = {}) => {
  const r = collectReport({ events, ref: '0123456789abcdef0123456789abcdef', health: emptyHealth(), codeOf: () => 'default_row', siteOf: () => ({ c: 'other', r: 'unlisted' }), revisions: [], registrableOf: etldPlusOne, ...more })
  expect(validateReport(r).ok, JSON.stringify(validateReport(r))).toBe(true)
  const by = (k: string) => r.rows.filter((x) => x.k === k) as unknown as Array<Record<string, unknown>>
  return { asks: by('ask'), blocks: by('block'), task: by('task')[0]! }
}

describe('TELEM3 G: the ask row', () => {
  it('control, tool kind, third of the task, repeat and its first answer, what the run did next, whether the step went through', () => {
    seq = 0
    const nodeStep = (at: number, extra: Record<string, unknown> = {}) => step(at, { actionClass: 'submit_form', origin: 'https://nodejs.org/x', kind: 'click', target: { role: 'button', name: 'Send' }, ...extra })
    const events = [
      state(0, 'running'), step(100),
      asked(200, 'a1'), resolved(300, 'a1', 'allow_once'), nodeStep(400),
      step(500),
      asked(600, 'a2'), resolved(700, 'a2', 'deny'), nodeStep(800, { verdict: 'block', decidedBy: 'user', delivery: 'not_sent' }), step(900, { actionClass: 'navigate', kind: 'navigate', origin: 'https://github.com/' }),
      state(1000, 'done'),
    ]
    const { asks } = run(events)
    expect(asks[0]).toMatchObject({ dom: 'nodejs.org', ctl: 'form_submit', tk: 'click', pos: 'middle', rep: false, prev: 'none', next: 'continued', okAfter: true })
    expect(asks[1]).toMatchObject({ pos: 'last', rep: true, prev: 'allow_once', next: 'changed', okAfter: false })
  })

  it('the kind of control comes from the step the question was about (its role and kind); no step to read = other / none', () => {
    seq = 0
    const ctl = (cls: string, kind: string, role?: string) => run([state(0, 'running'), asked(100, 'a', { actionClass: cls }), resolved(200, 'a'), step(300, { actionClass: cls, kind, origin: 'https://nodejs.org/x', ...(role ? { target: { role, name: 'n' } } : {}) }), state(400, 'done')]).asks[0]!.ctl
    expect([ctl('click', 'click', 'link'), ctl('click', 'click', 'button'), ctl('input_text', 'type', 'textbox'), ctl('file_upload', 'upload'), ctl('click', 'press'), ctl('click', 'select', 'combobox'), ctl('nav_new_origin', 'navigate'), ctl('click', 'hover')])
      .toEqual(['link', 'button', 'text_field', 'file', 'key', 'select', 'navigation', 'other'])
    const none = run([state(0, 'running'), asked(100, 'a'), resolved(200, 'a', 'deny'), state(300, 'done')]).asks[0]!
    expect(none).toMatchObject({ ctl: 'form_submit', tk: 'none', next: 'gave_up', okAfter: false })
  })

  it('what the run did next: continued, changed, gave up, stopped, ended', () => {
    seq = 0
    const next = (answer: string, after: RunEvent[]) => run([state(0, 'running'), asked(100, 'a'), resolved(200, 'a', answer), ...after]).asks[0]!.next
    const same = (at: number) => step(at, { actionClass: 'submit_form', origin: 'https://nodejs.org/x' })
    expect(next('allow_once', [same(300), step(400), state(500, 'done')])).toBe('continued')
    expect(next('allow_once', [same(300), state(500, 'done')])).toBe('ended')
    expect(next('allow_once', [same(300), state(500, 'error')])).toBe('gave_up')
    expect(next('deny', [step(300, { actionClass: 'navigate', origin: 'https://github.com/' }), state(500, 'done')])).toBe('changed')
    expect(next('deny', [same(300), same(350), state(500, 'done')])).toBe('continued') // it asked for the same thing again
    expect(next('deny', [state(500, 'done')])).toBe('gave_up')
    expect(next('allow_once', [same(300), state(350, 'stopping'), step(400), state(500, 'stopped')])).toBe('stopped')
  })
})

describe('TELEM3 G: the block row and the task row', () => {
  it('a block: what the run did next', () => {
    seq = 0
    const blk = (after: RunEvent[]) => run([state(0, 'running'), step(100, { actionClass: 'purchase', verdict: 'block', origin: 'https://nodejs.org/x', delivery: 'not_sent' }), ...after]).blocks[0]!.next
    expect(blk([step(200, { actionClass: 'read' }), state(300, 'done')])).toBe('changed')
    expect(blk([step(200, { actionClass: 'purchase', origin: 'https://nodejs.org/x' }), state(300, 'done')])).toBe('continued')
    expect(blk([state(300, 'done')])).toBe('gave_up')
    expect(blk([state(200, 'stopping'), state(300, 'stopped')])).toBe('stopped')
  })

  it('plan kind, version, platform from the host (closed formats), attended or scheduled, distinct listed domains that asked, the longest wait for the person', () => {
    seq = 0
    const events = [
      state(0, 'running'),
      asked(100, 'a1', { origin: 'https://nodejs.org/x' }), resolved(5100, 'a1'),
      asked(6000, 'a2', { origin: 'https://docs.nodejs.org/y' }), resolved(76_000, 'a2'), // 70 s
      asked(77_000, 'a3', { origin: 'https://github.com/z' }), resolved(77_500, 'a3'),
      asked(78_000, 'a4', { origin: 'https://unlisted-site-12345.example/q' }), resolved(78_200, 'a4'),
      ev(79_000, { type: 'schedule.fired', scheduleId: 's1' }),
      state(80_000, 'done'),
    ]
    const { task } = run(events, { env: { plan: 'plus', ver: '14.9.1-beta.3+abc', os: 'win' } })
    // RULED 16 Dec 2026 (the team, TELEM8): the release tag is part of the version; free text after it ('+abc') is still cut off
    expect(task).toMatchObject({ plan: 'plus', ver: '14.9.1-beta.3', os: 'win', runBy: 'scheduled', domN: 2, wMax: 'm1_5' })
    const plain = run([state(0, 'running'), state(100, 'done')], { env: { plan: 'team', ver: 'weird version', os: 'beos' } }).task
    expect(plain).toMatchObject({ plan: 'other', ver: '0.0.0', os: 'other', runBy: 'attended', domN: 0, wMax: 'lt1s' })
    expect(run([state(0, 'running'), state(100, 'done')]).task).toMatchObject({ plan: 'other', ver: '0.0.0', os: 'other' })
    // RULED 25 Dec 2026 (R1): Run now is a run with the person present
    expect(run([state(0, 'running'), ev(50, { type: 'schedule.fired', scheduleId: 's1', attended: true }), state(100, 'done')]).task).toMatchObject({ runBy: 'attended' })
  })
})

describe('TELEM3 G: the host gives plan, version, platform at the end of the task', () => {
  it('createDecisionReports reads `env` once per task; a throwing or absent env gives the closed defaults', async () => {
    const { createDecisionReports } = await import('../../src/guard/telemetry/reports')
    const { createMemorySink } = await import('../../src/guard/telemetry/sink')
    const { resetObserver } = await import('../../src/guard/telemetry/observer')
    const evs = [state(0, 'running'), state(100, 'done')]
    const store = { events: () => evs, settings: { get: <T,>(k: string, f?: T): T => (k === 'decisionReports' ? ('local' as T) : (f as T)) }, repo: () => ({ list: () => [] }) }
    const taskOf = async (env?: () => { plan?: string; ver?: string; os?: string }) => {
      resetObserver()
      const svc = createDecisionReports({ store: store as never, sink: createMemorySink(), ...(env ? { env } : {}) })
      return (await svc.onRunEnded({ runId: 'run-1' }))!.rows.find((r) => r.k === 'task') as unknown as Record<string, unknown>
    }
    expect(await taskOf(() => ({ plan: 'pro', ver: '14.9.2', os: 'mac' }))).toMatchObject({ plan: 'pro', ver: '14.9.2', os: 'mac' })
    expect(await taskOf(() => { throw new Error('x') })).toMatchObject({ plan: 'other', ver: '0.0.0', os: 'other' })
    expect(await taskOf()).toMatchObject({ plan: 'other', ver: '0.0.0', os: 'other' })
  })
})

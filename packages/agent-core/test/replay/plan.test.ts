// SPDX-License-Identifier: AGPL-3.0-only
// F18 playback plan: one global clock, markers for approvals/blocks/quarantine/takeover/grants on that clock, pure
// state-at-time projection, inert (no dispatcher/IPC in the module graph).
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ApprovalRequest, ProfileRef, RunEvent } from '../../src/contracts'
import { buildReplay, buildReplayPlan, frameAt, stateAt, type FrameRow } from '../../src/replay'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from '../runtime/helpers'

const A: ProfileRef = { profileId: 'a', label: 'A', name: 'Personal', home: true }
const B: ProfileRef = { profileId: 'b', label: 'B', name: 'Work', home: false }
const base = { runId: 'r', chatId: 'c' }

function frame(seq: number, at: number, tabId: string, kind: FrameRow['kind'] = 'tick', extra: Partial<FrameRow> = {}): FrameRow {
  return { id: `r:${seq}`, runId: 'r', chatId: 'c', seq, tabId, at, kind, path: `mem://r/${seq}.jpg`, bytes: 4, profile: A, ...extra }
}

const events: RunEvent[] = [
  { ...base, seq: 1, at: 10_000, type: 'run.state', state: 'running' },
  { ...base, seq: 2, at: 10_500, type: 'tab.claimed', tabId: 't1', profile: A, workerId: 'root', mode: 'owned' },
  { ...base, seq: 3, at: 11_000, type: 'step', step: { workerId: 'root', tool: 'snapshot', kind: 'snapshot', tabId: 't1', profile: A, summary: 'Looked at the page', delivery: 'done', verdict: 'allow' } },
  { ...base, seq: 4, at: 12_000, type: 'approval.requested', approval: { id: 'ap1', frameSeq: 3, tpl: 'approval.purchase', profile: A, ruleIds: ['x'] } as unknown as ApprovalRequest },
  { ...base, seq: 5, at: 14_000, type: 'approval.resolved', id: 'ap1', choice: 'allow_once', via: 'phone' },
  { ...base, seq: 6, at: 14_100, type: 'step', step: { workerId: 'root', tool: 'act', kind: 'click', tabId: 't1', profile: A, summary: 'Clicked', delivery: 'done', verdict: 'ask', frameSeq: 4 } },
  { ...base, seq: 7, at: 15_000, type: 'step', step: { workerId: 'w1', tool: 'act', kind: 'click', tabId: 't2', profile: B, summary: 'Clicked', delivery: 'not_sent', verdict: 'block', ruleIds: ['F2'] } },
  { ...base, seq: 8, at: 16_000, type: 'takeover', tabId: 't2', profile: B, state: 'user_control', reason: 'user_input_detected' },
  { ...base, seq: 9, at: 17_000, type: 'quarantine.decided', summary: { caseId: 'q1', workerId: 'root', profile: A, triggers: ['unknown_action'], decision: { outcome: 'allow', ruleIds: ['A3'], tpl: 't', caseId: 'q1' }, decidedBy: 'engine', latencyMs: 1800 } },
  { ...base, seq: 10, at: 18_000, type: 'run.state', state: 'stopping' },
  { ...base, seq: 11, at: 18_200, type: 'run.state', state: 'stopped' },
]
const frames: FrameRow[] = [
  frame(1, 10_600, 't1'),
  frame(2, 11_600, 't1'),
  frame(3, 12_000, 't1', 'pre', { box: { x: 5, y: 6, width: 7, height: 8 } }),
  frame(4, 14_300, 't1', 'post'),
  frame(5, 15_500, 't2', 'tick', { profile: B }),
  frame(6, 16_500, 't2', 'final', { profile: B }),
  frame(7, 17_500, 't1', 'tick', { ephemeral: true }),
]

describe('buildReplayPlan', () => {
  const plan = buildReplayPlan({ runId: 'r', events, frames })

  it('puts frames, steps and markers on one clock starting at the first event', () => {
    expect(plan.clock).toEqual({ startAt: 10_000, endAt: 18_200, durationMs: 8200 })
    expect(plan.frames.map((f) => [f.seq, f.tMs])).toEqual([[1, 600], [2, 1600], [3, 2000], [4, 4300], [5, 5500], [6, 6500]]) // ephemeral frame 7 excluded
    expect(plan.steps.map((s) => [s.tool, s.tMs, s.profile.label])).toEqual([['snapshot', 1000, 'A'], ['act', 4100, 'A'], ['act', 5000, 'B']])
  })

  it('the total ends at the last thing the replay shows: later events with no row (receipt, an unlock audit line) do not stretch it', () => {
    const later: RunEvent[] = [
      ...events,
      { ...base, seq: 12, at: 21_000, type: 'notice', level: 'info', tpl: 'notice.replay_unlocked', values: { scope: 'view' } },
      { ...base, seq: 13, at: 300_000, type: 'notice', level: 'info', tpl: 'notice.replay_unlocked', values: { scope: 'export' } },
    ]
    const p = buildReplayPlan({ runId: 'r', events: later, frames })
    const lastShown = Math.max(...p.frames.map((f) => f.tMs), ...p.steps.map((s) => s.tMs), ...p.markers.map((m) => m.tMs))
    expect(p.clock.durationMs).toBe(lastShown)
    expect(p.clock).toEqual({ startAt: 10_000, endAt: 18_200, durationMs: 8200 })
  })

  it('markers cover approvals (with the pre-action frame), blocks, quarantine, takeover and stop', () => {
    const byKind = (k: string) => plan.markers.filter((m) => m.kind === k)
    expect(byKind('approval')).toHaveLength(2)
    expect(byKind('approval')[0]).toMatchObject({ severity: 'ask', tMs: 2000, frameSeq: 3, tpl: 'replay.approval.requested' })
    expect(byKind('approval')[1]).toMatchObject({ tpl: 'replay.approval.resolved', values: { choice: 'allow_once', via: 'phone' } })
    expect(byKind('block')[0]).toMatchObject({ severity: 'block', ruleIds: ['F2'], profile: { label: 'B' } })
    expect(byKind('takeover')[0]).toMatchObject({ tpl: 'replay.takeover.user_control', tabId: 't2' })
    expect(byKind('quarantine')[0]).toMatchObject({ values: { outcome: 'allow' }, ruleIds: ['A3'] })
    expect(byKind('stop').map((m) => m.tpl)).toEqual(['replay.run.stopping', 'replay.run.stopped'])
    expect(plan.markers.map((m) => m.tMs)).toEqual([...plan.markers.map((m) => m.tMs)].sort((a, b) => a - b))
  })

  it('the write step that had a pre-action frame is a marker pointing at it', () => {
    const m = plan.markers.find((x) => x.eventSeq === 6)!
    expect(m).toMatchObject({ kind: 'step', severity: 'ask', frameSeq: 4 })
  })

  it('tabs know their profile (badge on every frame)', () => {
    expect(plan.tabs.find((t) => t.tabId === 't2')?.profile?.label).toBe('B')
  })
})

describe('REPM: the plan carries the facts the replay\'s marks are read from (all already recorded)', () => {
  const evs: RunEvent[] = [
    { ...base, seq: 1, at: 10_000, type: 'run.state', state: 'running' },
    { ...base, seq: 2, at: 11_000, type: 'step', step: { workerId: 'root', tool: 'fill_saved_login', kind: 'vault_fill', tabId: 't1', profile: A, summary: 'Filled the saved login', say: { id: 'say.step.vault.login_l', p: { account: 'o...@example.com' } }, delivery: 'done', verdict: 'allow', decidedBy: 'rule' } },
    { ...base, seq: 3, at: 12_000, type: 'step', step: { workerId: 'root', tool: 'act', kind: 'click', tabId: 't1', profile: A, summary: 'Clicked Send', delivery: 'not_sent', verdict: 'block', decidedBy: 'quarantine_engine' } },
    { ...base, seq: 4, at: 13_000, type: 'run.state', state: 'awaiting_approval' },
    { ...base, seq: 5, at: 13_010, type: 'approval.requested', approval: { id: 'ap9', tpl: 'approval.purchase', actionClass: 'purchase', profile: A, ruleIds: [] } as unknown as ApprovalRequest },
    { ...base, seq: 6, at: 16_000, type: 'approval.resolved', id: 'ap9', choice: 'deny', via: 'panel' },
    { ...base, seq: 7, at: 16_010, type: 'run.state', state: 'running' },
    { ...base, seq: 8, at: 17_000, type: 'quarantine.decided', summary: { caseId: 'q1', workerId: 'root', profile: A, triggers: ['unknown_action'], decision: { outcome: 'allow', ruleIds: ['A3'], tpl: 't', caseId: 'q1' }, decidedBy: 'engine', latencyMs: 1400 } },
    { ...base, seq: 9, at: 17_500, type: 'approval.requested', approval: { id: 'ap10', tpl: 'approval.send', actionClass: 'send_message', profile: A, ruleIds: [] } as unknown as ApprovalRequest },
    { ...base, seq: 10, at: 17_600, type: 'approval.resolved', id: 'ap10', choice: 'allow_once', via: 'panel' },
  ]
  const plan = buildReplayPlan({ runId: 'r', events: evs, frames: [] })
  it('a step keeps who decided it and its own sentence (id and masked parameters)', () => {
    expect(plan.steps[0]).toMatchObject({ decidedBy: 'rule', say: { id: 'say.step.vault.login_l', p: { account: 'o...@example.com' } } })
    expect(plan.steps[1]).toMatchObject({ decidedBy: 'quarantine_engine', delivery: 'not_sent' })
  })
  it('a wait for the person and a short answered question both say what the question was about; a safety check keeps its time', () => {
    expect(plan.markers.find((m) => m.kind === 'wait')?.values).toMatchObject({ what: 'approval', choice: 'deny', actionClass: 'purchase' })
    expect(plan.markers.find((m) => m.tpl === 'replay.approval.resolved')?.values).toMatchObject({ choice: 'allow_once', actionClass: 'send_message' })
    expect(plan.markers.find((m) => m.tpl === 'replay.quarantine.decided')?.values).toMatchObject({ outcome: 'allow', ms: 1400 })
  })
})

describe('REPM: every question the person answered is a row and a mark, whatever its length', () => {
  const st = (seq: number, at: number, state: string): RunEvent => ({ ...base, seq, at, type: 'run.state', state } as RunEvent)
  const waits = (evs: RunEvent[], frs: FrameRow[] = []) => buildReplayPlan({ runId: 'r', events: evs, frames: frs }).markers.filter((m) => m.kind === 'wait')
  it('the real run: a plan wait of 981 ms (running, awaiting_rules, running ...) is a wait marker, the next question another', () => {
    const evs: RunEvent[] = [st(1, 1_000, 'running'), st(3, 1_011, 'awaiting_rules'), st(5, 1_992, 'running'), st(16, 2_700, 'awaiting_approval'),
      { ...base, seq: 17, at: 2_703, type: 'approval.requested', approval: { id: 'a', tpl: 'x', actionClass: 'submit_form', profile: A, ruleIds: [] } as unknown as ApprovalRequest },
      { ...base, seq: 18, at: 3_056, type: 'approval.resolved', id: 'a', choice: 'allow_once', via: 'panel' }, st(19, 3_059, 'running'), st(38, 9_000, 'done')]
    const markers = buildReplayPlan({ runId: 'r', events: evs, frames: [] }).markers
    expect(markers.filter((m) => m.kind === 'wait').map((m) => [m.values?.what, m.values?.choice])).toEqual([['plan', 'run']])
    // the 353 ms approval after it is answered at once: it keeps its own requested / resolved markers (the panel marks the answer)
    expect(markers.some((m) => m.tpl === 'replay.approval.resolved')).toBe(true)
  })
  it('a plan wait shorter than one second is a row', () => {
    expect(waits([st(1, 0, 'awaiting_rules'), st(2, 300, 'running'), st(3, 5_000, 'done')]).map((m) => [m.values?.what, m.values?.choice, m.values?.ms])).toEqual([['plan', 'run', 300]])
  })
  it('a plan wait before the first frame sits at 0:00', () => {
    const w = waits([st(1, 10_000, 'awaiting_rules'), st(2, 12_500, 'running'), st(3, 20_000, 'done')], [frame(1, 15_000, 't1')])
    expect(w).toHaveLength(1)
    expect(w[0]!.tMs).toBe(0)
  })
  it('a plan wait directly followed by an approval wait (no running between) is two rows, never relabelled', () => {
    const w = waits([st(1, 0, 'awaiting_rules'), st(2, 3_000, 'awaiting_approval'), st(3, 6_000, 'running'), st(4, 7_000, 'done')])
    expect(w.map((m) => [m.values?.what, m.values?.ms])).toEqual([['plan', 3000], ['approval', 3000]])
  })
})

describe('stateAt / frameAt are pure functions of time', () => {
  const plan = buildReplayPlan({ runId: 'r', events, frames })

  it('current step, camera tab and frame at t', () => {
    expect(stateAt(plan, 0)).toMatchObject({ stepIndex: -1, tabId: 't1', markerIndex: -1 })
    expect(stateAt(plan, 0).frame?.seq).toBe(1) // clamps to the first frame of the camera tab
    const s = stateAt(plan, 4200)
    expect(s.stepIndex).toBe(1)
    expect(s.tabId).toBe('t1')
    expect(s.frame?.seq).toBe(3)
    const s2 = stateAt(plan, 6000)
    expect(s2.tabId).toBe('t2')
    expect(s2.frame?.seq).toBe(5)
  })

  it('forward seek, backward seek and replay of the same time give identical state', () => {
    const a = stateAt(plan, 5200)
    stateAt(plan, 100)
    stateAt(plan, 7000)
    const b = stateAt(plan, 5200)
    expect(b).toEqual(a)
  })

  it('frameAt clamps before the first frame of a tab and returns null for unknown tabs', () => {
    expect(frameAt(plan, 't2', 0)?.seq).toBe(5)
    expect(frameAt(plan, 't2', 99_999)?.seq).toBe(6)
    expect(frameAt(plan, 'nope', 0)).toBeNull()
    expect(frameAt(plan, null, 0)).toBeNull()
  })

  it('an empty run still has a plan (history of a run with no frames)', () => {
    const p = buildReplayPlan({ runId: 'x', events: [], frames: [] })
    expect(p.clock.durationMs).toBe(0)
    expect(stateAt(p, 0)).toEqual({ stepIndex: -1, tabId: null, frame: null, markerIndex: -1 })
  })

  it('does not mutate its input', () => {
    const ev = structuredClone(events)
    const fr = structuredClone(frames)
    buildReplayPlan({ runId: 'r', events: ev, frames: fr })
    expect(ev).toEqual(events)
    expect(fr).toEqual(frames)
  })
})

describe('replay is inert', () => {
  it('the replay module imports no dispatcher, run manager, approvals, tab registry or IPC', () => {
    const dir = join(__dirname, '..', '..', 'src', 'replay')
    // S2: the sensitive-site list has ONE source (policy/sensitive-sites.ts, pure: tldts + url helpers, no runtime state)
    const allowed = [/^node:/, /^\.\.\/contracts$/, /^\.\.\/runtime\/util$/, /^\.\//, /^\.\.\/policy\/sensitive-sites$/]
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
      const text = readFileSync(join(dir, file), 'utf8')
      for (const m of text.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
        expect(allowed.some((re) => re.test(m[1])), `${file} imports ${m[1]}`).toBe(true)
      }
      expect(text, file).not.toMatch(/IPC_INVOKE|ipcRenderer|ipcMain|\.dispatch\(|acira-agent:/)
    }
  })

  it('plan.ts has no runtime imports at all (types only)', () => {
    const text = readFileSync(join(__dirname, '..', '..', 'src', 'replay', 'plan.ts'), 'utf8')
    for (const m of text.matchAll(/^import\s+(?!type)[^\n]*from\s+['"]([^'"]+)['"]/gm)) throw new Error(`runtime import in plan.ts: ${m[1]}`)
  })
})

// --- end to end: the real dispatcher + recorder produce a replayable run --------------------------------------
const idleAgent = () =>
  fakeAgentFactory(
    (opts) =>
      new Promise<void>((resolve) => {
        if (opts.signal?.aborted) return resolve()
        opts.signal?.addEventListener('abort', () => resolve(), { once: true })
      }),
  )
let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

describe('capture + plan end to end', () => {
  it('an approved purchase leaves: pre-action frame with the box, post-action frame, markers on one clock; replay.get works from history', async () => {
    const h = makeHarness({ agent: idleAgent() })
    hs.push(h)
    const { run } = await startIdleAgentRun(h)
    const tab = h.host.addTab('https://shop.test/cart')
    h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
    await h.rt.tabs.whenReady(run.id, 'root')
    h.world.elements.set('buy', { role: 'button', name: 'Buy now', backendNodeId: 2, rect: { x: 10, y: 20, width: 30, height: 40 } })
    const p = h.rt.dispatcher.dispatch(run, { tool: 'act', args: { tab: tab.tabId, kind: 'click', ref: 'buy' }, workerId: 'root', signal: new AbortController().signal })
    await h.waitFor(() => h.rt.approvals.pending(run.id).length === 1)
    const req = h.rt.approvals.pending(run.id)[0]
    expect(req.frameSeq).toBe(1)
    h.rt.answerApproval({ id: req.id, choice: 'allow_once', via: 'panel' })
    await p
    h.rt.stop(run.id)
    await h.waitFor(() => run.isTerminal())

    const plan = buildReplay(h.store, run.id)
    const kinds = plan.frames.map((f) => f.kind)
    expect(kinds[0]).toBe('pre')
    expect(plan.frames[0].box).toEqual({ x: 10, y: 20, width: 30, height: 40 })
    expect(kinds).toContain('post')
    expect(kinds.at(-1)).toBe('final')
    // answered at once (shorter than a human wait): the approval keeps its own marker with the card's pre-action frame
    const approval = plan.markers.find((m) => m.kind === 'approval' && m.severity === 'ask')!
    expect(approval.frameSeq).toBe(1)
    expect(plan.steps.find((s) => s.tool === 'act')).toMatchObject({ delivery: 'done', verdict: 'ask', profile: { label: 'A' } })
    expect(plan.steps.find((s) => s.tool === 'act')?.frameSeq).toBeTypeOf('number') // the post-action frame
    expect(plan.markers.some((m) => m.kind === 'stop')).toBe(true)
    expect(plan.clock.durationMs).toBeGreaterThan(0)
    // each frame belongs to the tab and carries the account badge
    expect(plan.frames.every((f) => f.tabId === tab.tabId && f.profile?.label === 'A')).toBe(true)
  })

  it('deleting the chat deletes its frames', async () => {
    const h = makeHarness({ agent: idleAgent() })
    hs.push(h)
    const { run } = await startIdleAgentRun(h, { chatId: 'chat-del' })
    const tab = h.host.addTab('https://shop.test/')
    h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
    await h.rt.tabs.whenReady(run.id, 'root')
    await h.rt.recorder.frame(run, { tabId: tab.tabId, kind: 'post' })
    expect(h.store.repo('frames').list()).toHaveLength(1)
    h.rt.deleteChat('chat-del')
    await h.waitFor(() => run.isTerminal())
    expect(h.store.repo('frames').list()).toHaveLength(0)
  })
})

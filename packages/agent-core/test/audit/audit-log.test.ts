// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-9: the Audit log: every step of every run, session by session, one source with Activity, secrets never in a row or an export.
import { afterEach, describe, expect, it } from 'vitest'
import type { ApprovalRequest, QuarantineCaseSummary, RunEvent, StepEvent } from '../../src/contracts'
import { createActivityIpc } from '../../src/audit/activity-ipc'
import { AUDIT_GROUPS, type AuditGroup, type AuditRow, type AuditSession } from '../../src/audit/audit-log'
import { createAuditIpc, isAuditLogExport } from '../../src/audit/audit-ipc'
import { stepSummary, stepWhere } from '../../src/runtime/summary'
import { sayEnglish, SAY_EN } from '../../src/say'
import { MemStore } from '../runtime/helpers'

type Row = Record<string, unknown> & { id: string }
const T0 = Date.UTC(2026, 10, 21, 12, 0, 0)
const PROFILE = { profileId: 'p1', label: 'Work', name: 'Work', home: true } as never

const step = (over: Partial<StepEvent>): StepEvent => ({ workerId: 'root', tool: 'act', kind: 'click', profile: PROFILE, summary: 'Clicked button “Go”', delivery: 'done', origin: 'https://booking.com', ...over })
const approval = (over: Partial<ApprovalRequest>): ApprovalRequest =>
  ({ id: 'ap1', runId: 'r1', workerId: 'root', principal: { kind: 'agent', chatId: 'c1' }, profile: PROFILE, actionClass: 'purchase', tpl: 'approval.purchase', values: {}, origin: 'https://booking.com', ruleIds: ['default.ask_first.purchase'], whyTpl: 'why', digest: 'd', choices: [], notInRequest: false, ...over }) as ApprovalRequest

function setup() {
  const store = new MemStore()
  const chats = store.repo<Row>('chats')
  const runs = store.repo<Row>('runs')
  const frames = store.repo<Row>('frames')
  const revisions = store.repo<Row>('rule_revisions')
  const seqs = new Map<string, number>()
  const emit = (runId: string, chatId: string, at: number, e: Record<string, unknown>) => {
    const seq = (seqs.get(runId) ?? 0) + 1
    seqs.set(runId, seq)
    store.appendEvent({ runId, chatId, seq, at, ...e } as RunEvent)
    return seq
  }
  const q: QuarantineCaseSummary = { caseId: 'q1', workerId: 'root', profile: PROFILE, triggers: ['injection_tripwire'], decision: { outcome: 'block', ruleIds: ['q.rule1'], tpl: 'q', caseId: 'q1' }, decidedBy: 'engine', latencyMs: 812 }

  // chat 1, run r1: every kind of thing an agent does, in order, with a recording
  chats.put({ id: 'c1', title: 'Lisbon hotel for March', createdAt: T0, updatedAt: T0, homeProfileId: 'p1' })
  runs.put({ id: 'r1', chatId: 'c1', state: 'stopped', startedAt: T0, endedAt: T0 + 120_000, homeProfileId: 'p1', posture: 'ask_first', providerId: 'anthropic', modelId: 'claude-sonnet-5-5', principal: { kind: 'agent', chatId: 'c1' } })
  const ev = (at: number, e: Record<string, unknown>) => emit('r1', 'c1', T0 + at, e)
  ev(500, { type: 'worker.state', workerId: 'w1', label: 'Price checker', profile: PROFILE, state: 'running' })
  ev(1000, { type: 'step', step: step({ kind: 'navigate', actionClass: 'nav_new_origin', verdict: 'allow', decidedBy: 'rule', summary: 'Went to booking.com', dest: 'https://booking.com', destPath: '/search', origin: undefined, ruleIds: ['default.ask_first.nav_new_origin'] }) })
  ev(2000, { type: 'step', step: step({ kind: 'snapshot', actionClass: 'read', verdict: 'allow', decidedBy: 'rule', summary: 'Looked at the page' }) })
  ev(3000, { type: 'step', step: step({ kind: 'scroll', actionClass: 'read', verdict: 'allow', decidedBy: 'rule', summary: 'Scrolled the page' }) })
  ev(4000, { type: 'step', step: step({ kind: 'click', actionClass: 'click', verdict: 'allow', decidedBy: 'rule', summary: 'Clicked button “Search”', target: { role: 'button', name: 'Search' }, path: '/search', ruleIds: ['default.ask_first.click'] }) })
  ev(5000, { type: 'step', step: step({ kind: 'type', actionClass: 'input_text', verdict: 'allow', decidedBy: 'rule', summary: 'Typed into textbox “Email”', target: { role: 'textbox', name: 'Email' }, sent: { host: 'booking.com', typedBytes: 14, urlBytes: 0 } }) })
  ev(5500, { type: 'step', step: step({ kind: 'fill', actionClass: 'input_text', verdict: 'allow', decidedBy: 'rule', summary: 'Filled 3 fields', fieldCount: 3 }) })
  ev(6000, { type: 'step', step: step({ kind: 'select', actionClass: 'select', verdict: 'allow', decidedBy: 'rule', summary: 'Chose an option in combobox “Guests”', target: { role: 'combobox', name: 'Guests' } }) })
  ev(7000, { type: 'step', step: step({ kind: 'upload', actionClass: 'file_upload', verdict: 'allow', decidedBy: 'rule', summary: 'Attached a file' }) })
  ev(8000, { type: 'step', step: step({ kind: 'download', actionClass: 'file_download', verdict: 'allow', decidedBy: 'rule', summary: 'Downloaded a file', file: { name: 'invoice.pdf', path: 'C:/x/invoice.pdf', format: 'pdf', bytes: 2048 } }) })
  ev(8500, { type: 'step', step: step({ kind: 'tab_open', actionClass: 'tab_open', verdict: 'allow', decidedBy: 'rule', summary: 'Opened a new tab (maps.example)', dest: 'https://maps.example' }) })
  ev(8600, { type: 'step', step: step({ kind: 'tab_close', actionClass: 'read', verdict: 'allow', decidedBy: 'rule', summary: 'Closed a tab' }) })
  ev(9000, { type: 'step', step: step({ kind: 'vault_fill', actionClass: 'credential_fill', verdict: 'allow', decidedBy: 'rule', summary: 'Filled a saved login or card (Booking, m•••@gmail.com)', sent: { host: 'booking.com', typedBytes: 0, urlBytes: 0, vault: 'login' } }) })
  ev(9500, { type: 'step', step: step({ kind: 'connector', tool: 'mcp__notes__add', actionClass: 'connector_write', verdict: 'allow', decidedBy: 'rule', summary: 'Used notes', origin: 'mcp:notes' }) })
  ev(9600, { type: 'step', step: step({ kind: 'meta', tool: 'set_progress', summary: 'Updated the progress list', delivery: 'not_sent' }) })
  ev(9700, { type: 'step', step: step({ workerId: 'w1', kind: 'read', actionClass: 'read', verdict: 'allow', decidedBy: 'rule', summary: 'Read the page' }) })
  ev(10_000, { type: 'approval.requested', approval: approval({ values: { amount: '€352', merchant: 'booking.com', text: 'SECRET-TYPED-TEXT' }, frameSeq: 3 }) })
  ev(22_000, { type: 'approval.resolved', id: 'ap1', choice: 'allow_once', via: 'phone' })
  ev(23_000, { type: 'step', step: step({ actionClass: 'purchase', verdict: 'ask', decidedBy: 'phone', ruleIds: ['default.ask_first.purchase'], summary: 'Clicked button “Pay now”', target: { role: 'button', name: 'Pay now' }, frameSeq: 3 }) })
  ev(30_000, { type: 'step', step: step({ actionClass: 'send_message', verdict: 'block', decidedBy: 'rule', ruleIds: ['u_rule1'], delivery: 'not_sent', summary: 'Clicked button “Send”' }) })
  ev(31_000, { type: 'quarantine.opened', caseId: 'q1', workerId: 'root', profile: PROFILE, triggers: ['injection_tripwire'], stage: 'evidence' })
  ev(31_300, { type: 'quarantine.opened', caseId: 'q1', workerId: 'root', profile: PROFILE, triggers: ['injection_tripwire'], stage: 'destination' }) // the same case reports its next stage
  ev(31_600, { type: 'quarantine.opened', caseId: 'q1', workerId: 'root', profile: PROFILE, triggers: ['injection_tripwire'], stage: 'rules' })
  ev(31_900, { type: 'quarantine.decided', summary: q })
  ev(32_000, { type: 'step', step: step({ actionClass: 'submit_form', verdict: 'block', decidedBy: 'quarantine_engine', delivery: 'not_sent', summary: 'Clicked button “Export contacts”' }) })
  ev(33_000, { type: 'takeover', tabId: 't1', profile: PROFILE, state: 'requested', reason: 'two_factor' })
  ev(34_000, { type: 'takeover', tabId: 't1', profile: PROFILE, state: 'handed_back', reason: 'two_factor' })
  ev(35_000, { type: 'notice', level: 'error', tpl: 'notice.provider_unavailable' })
  ev(36_000, { type: 'external.session', pairingId: 'pr1', client: 'Claude Code', state: 'started' })
  ev(37_000, { type: 'schedule.fired', scheduleId: 's1' })
  ev(38_000, { type: 'run.state', state: 'stopping', reason: 'user' })
  ev(39_000, { type: 'run.state', state: 'stopped', reason: 'user' })
  frames.put({ id: 'r1:3', runId: 'r1', chatId: 'c1', seq: 3, tabId: 't1', at: T0 + 10_000, kind: 'pre', box: { x: 10, y: 20, width: 100, height: 30 }, capture: { imageW: 1000, imageH: 600 }, path: 'x', bytes: 10 })
  revisions.put({ id: 'u_rule1@1', ruleId: 'u_rule1', revision: 1, rule: { id: 'u_rule1', layer: 'user', scope: 'website', origin: 'https://booking.com', actionClass: 'send_message', decision: 'block', locked: false, source: 'user', revision: 1, createdAt: T0 }, change: 'created', by: 'user', at: T0 + 50_000 })

  // run r2 in the same chat with another model, no recording
  runs.put({ id: 'r2', chatId: 'c1', state: 'done', startedAt: T0 + 86_400_000, endedAt: T0 + 86_460_000, homeProfileId: 'p1', posture: 'read_only', providerId: 'openai', modelId: 'gpt-6.1', principal: { kind: 'schedule', scheduleId: 's1' } })
  emit('r2', 'c1', T0 + 86_401_000, { type: 'step', step: step({ actionClass: 'read', verdict: 'allow', decidedBy: 'rule', kind: 'read', summary: 'Read the page', origin: 'https://news.example' }) })
  emit('r2', 'c1', T0 + 86_402_000, { type: 'run.state', state: 'done' })

  // chat 2, profile p2: not visible to p1's window
  chats.put({ id: 'c2', title: 'Bank statement', createdAt: T0 + 2, updatedAt: T0 + 2, homeProfileId: 'p2' })
  runs.put({ id: 'r3', chatId: 'c2', state: 'done', startedAt: T0 + 172_800_000, endedAt: T0 + 172_900_000, homeProfileId: 'p2' })
  emit('r3', 'c2', T0 + 172_801_000, { type: 'step', step: step({ actionClass: 'transfer', verdict: 'ask', decidedBy: 'user', summary: 'Clicked button “Send money”', origin: 'https://bank.example' }) })

  const activity = createActivityIpc({ store, scrub: (t) => t.replace(/hunter2/g, '[redacted]'), rules: () => [{ id: 'u_rule1', layer: 'user', decision: 'block', actionClass: 'send_message', origin: 'https://booking.com' }], now: () => T0 + 999_999_999, exportRun: async () => ({}) })
  const audit = createAuditIpc({ store, scrub: (t) => t.replace(/hunter2/g, '[redacted]'), index: activity.index, rules: () => [{ id: 'u_rule1', layer: 'user', decision: 'block', actionClass: 'send_message', origin: 'https://booking.com' }], now: () => T0 + 999_999_999 })
  return { store, audit, activity, emit }
}

type Sessions = { sessions: AuditSession[]; total: number; nextCursor?: string; facets?: { sites: Array<{ host: string }>; chats: Array<{ chatId: string }> } }
type Steps = { session: AuditSession; rows: AuditRow[]; total: number; nextCursor?: string; facets: { groups: Array<{ id: string; count: number }>; decisions: Array<{ id: string }>; sites: Array<{ host: string }> } }
const sessions = async (h: ReturnType<typeof setup>['audit'], payload: unknown = {}, scope?: { profileId?: string }) => (await h.handlers['audit.sessions'](payload, scope)) as unknown as Sessions
const steps = async (h: ReturnType<typeof setup>['audit'], payload: unknown, scope?: { profileId?: string }) => (await h.handlers['audit.steps'](payload, scope)) as unknown as Steps

describe('audit.sessions', () => {
  it('lists one session per run, newest first, with duration, steps, decision counts, the model and whether it has a recording', async () => {
    const { audit } = setup()
    const out = await sessions(audit, { facets: true })
    expect(out.sessions.map((s) => s.runId)).toEqual(['r3', 'r2', 'r1'])
    const r1 = out.sessions.find((s) => s.runId === 'r1')!
    expect(r1).toMatchObject({ chatTitle: 'Lisbon hotel for March', durationMs: 120_000, state: 'stopped', hasRecording: true, model: 'anthropic/claude-sonnet-5-5', posture: 'ask_first', by: 'you' })
    // asked: the paid purchase; blocked: the message; quarantined: the export; allowed: everything else a step did
    expect(r1.counts).toMatchObject({ asked: 1, blocked: 1, quarantined: 1 })
    expect(r1.counts.allowed).toBeGreaterThan(10)
    expect(r1.steps).toBeGreaterThan(r1.actions)
    expect(r1.sites).toContain('booking.com')
    const r2 = out.sessions.find((s) => s.runId === 'r2')!
    expect(r2).toMatchObject({ hasRecording: false, by: 'schedule', posture: 'read_only', model: 'openai/gpt-6.1' })
    expect(out.facets?.chats.length).toBe(2)
  })

  it('shows a window only its own profile’s sessions', async () => {
    const { audit } = setup()
    expect((await sessions(audit, {}, { profileId: 'p1' })).sessions.map((s) => s.runId)).toEqual(['r2', 'r1'])
    expect((await sessions(audit, {}, { profileId: 'p2' })).sessions.map((s) => s.runId)).toEqual(['r3'])
  })

  it('narrows by site, action group, decision, chat and search; a session matches when any of its rows does', async () => {
    const { audit } = setup()
    expect((await sessions(audit, { filters: { site: ['bank.example'] } })).sessions.map((s) => s.runId)).toEqual(['r3'])
    expect((await sessions(audit, { filters: { decision: ['blocked'] } })).sessions.map((s) => s.runId)).toEqual(['r1'])
    expect((await sessions(audit, { filters: { kind: ['files'] } })).sessions.map((s) => s.runId)).toEqual(['r1'])
    expect((await sessions(audit, { filters: { chatId: ['c2'] } })).sessions.map((s) => s.runId)).toEqual(['r3'])
    expect((await sessions(audit, { query: 'lisbon' })).sessions.map((s) => s.runId)).toEqual(['r2', 'r1']) // by the chat's title
    expect((await sessions(audit, { query: 'pay now' })).sessions.map((s) => s.runId)).toEqual(['r1']) // by a step's sentence
    expect((await sessions(audit, { query: 'nothing like this' })).total).toBe(0)
  })

  it('pages with a cursor', async () => {
    const { audit } = setup()
    const first = await sessions(audit, { limit: 2 })
    expect(first.sessions.length).toBe(2)
    expect(first.nextCursor).toBeTruthy()
    const second = await sessions(audit, { limit: 2, cursor: first.nextCursor })
    expect(second.sessions.map((s) => s.runId)).toEqual(['r1'])
    expect(second.nextCursor).toBeUndefined()
  })
})

describe('audit.steps: completeness', () => {
  it('has a row for every kind of thing the agent did, in order, with its offset into the run', async () => {
    const { audit } = setup()
    const out = await steps(audit, { runId: 'r1' })
    const kinds = new Set(out.rows.map((r) => r.kind))
    for (const k of ['navigate', 'snapshot', 'scroll', 'click', 'type', 'fill', 'select', 'upload', 'download', 'tab_open', 'tab_close', 'vault_fill', 'connector', 'meta', 'read', 'approval.asked', 'approval.answered', 'quarantine.started', 'quarantine.decided', 'worker', 'takeover', 'error', 'external', 'schedule', 'stop', 'rule_change', 'run.started']) expect(kinds, k).toContain(k)
    // every group of the Action filter has something
    const groups = new Set(out.rows.map((r) => r.group))
    for (const g of AUDIT_GROUPS) expect(groups.has(g as AuditGroup), g).toBe(true)
    expect(out.rows.map((r) => r.at)).toEqual([...out.rows.map((r) => r.at)].sort((a, b) => a - b))
    expect(out.rows.every((r) => r.offsetMs === r.at - T0)).toBe(true)
    expect(out.rows.every((r) => r.id.startsWith('r1:'))).toBe(true)
    expect(new Set(out.rows.map((r) => r.id)).size).toBe(out.rows.length)
  })

  it('records one safety check once, however many stages the case reports (it showed three identical rows)', async () => {
    const { audit } = setup()
    const rows = (await steps(audit, { runId: 'r1' })).rows
    expect(rows.filter((r) => r.kind === 'quarantine.started')).toHaveLength(1)
  })

  it('says who did what: the helper, the account, the model, where, to what, and the decision with the rule’s plain name', async () => {
    const { audit } = setup()
    const rows = (await steps(audit, { runId: 'r1' })).rows
    expect(rows.find((r) => r.kind === 'read' && r.worker)).toMatchObject({ worker: 'Price checker', account: 'Work' })
    const nav = rows.find((r) => r.kind === 'navigate')!
    expect(nav).toMatchObject({ site: 'booking.com', to: 'booking.com/search', decision: 'allowed' })
    const click = rows.find((r) => r.sentence === 'Clicked button “Search”')!
    expect(click).toMatchObject({ target: { role: 'button', name: 'Search' }, where: 'booking.com/search', model: 'anthropic/claude-sonnet-5-5' })
    expect(click.ruleNames).toEqual(['Acira’s default for “Click buttons and links”'])
    const paid = rows.find((r) => r.sentence === 'Paid €352')!
    expect(paid).toMatchObject({ decision: 'asked_allowed', evidenceId: 'r1:3' })
    expect(paid.decidedBy?.user).toMatchObject({ surface: 'phone' })
    expect(paid.ruleNames).toEqual(['Acira’s default for “Pay or buy”'])
    const blocked = rows.find((r) => r.sentence === 'Clicked button “Send”')!
    expect(blocked).toMatchObject({ decision: 'blocked' })
    expect(blocked.ruleNames).toEqual(['Your rule: Send a message on booking.com is Block'])
    const stopped = rows.find((r) => r.decision === 'quarantined')!
    expect(stopped.quarantine).toMatchObject({ outcome: 'block', triggers: ['injection_tripwire'], caseId: 'q1' })
  })

  it('writes approvals as two rows (who answered, where, how long it waited), a safety check as two, and rule changes during the run', async () => {
    const { audit } = setup()
    const rows = (await steps(audit, { runId: 'r1' })).rows
    expect(rows.find((r) => r.kind === 'approval.asked')!.sentence).toBe('Asked you: Pay or buy €352 (booking.com)')
    const answered = rows.find((r) => r.kind === 'approval.answered')!
    expect(answered.sentence).toBe('You allowed it once on your phone (after 12 s)')
    expect(answered.answer).toEqual({ choice: 'allow_once', via: 'phone', waitedMs: 12_000 })
    expect(rows.find((r) => r.kind === 'quarantine.started')!.sentence).toBe('Safety check started: a page tried to give the agent instructions')
    expect(rows.find((r) => r.kind === 'quarantine.decided')!.sentence).toBe('Safety check: stopped it')
    expect(rows.find((r) => r.kind === 'rule_change')!.sentence).toBe('Rule added: Send a message on booking.com is Block')
    expect(rows.find((r) => r.kind === 'takeover')!.sentence).toBe('Asked you to take over: a two-factor code')
    expect(rows.filter((r) => r.kind === 'stop').map((r) => r.sentence)).toEqual(['Stop was pressed', 'The task stopped'])
  })

  it('every row the ledger builds carries its sentence as an id beside the English, and the English is exactly what the id says', async () => {
    const { audit } = setup()
    let withSay = 0
    for (const runId of ['r1', 'r2']) {
      for (const r of (await steps(audit, { runId })).rows) {
        if (!r.say) continue
        withSay++
        expect(r.say.id in SAY_EN, r.say.id).toBe(true)
        expect(r.sentence, r.say.id).toBe(sayEnglish(r.say))
      }
    }
    expect(withSay).toBeGreaterThan(8)
    // the rows of a step stored before ids existed keep only their English
    const steps1 = (await steps(audit, { runId: 'r1' })).rows.filter((r) => r.action)
    expect(steps1.length).toBeGreaterThan(0)
    for (const r of steps1) expect(r.sentence).not.toBe('')
  })

  it('says when the chat switched model, and who started the run', async () => {
    const { audit } = setup()
    const r2 = (await steps(audit, { runId: 'r2' })).rows
    // no provider or model id in a sentence: they are fields (the page shows a model by its display name)
    expect(r2[0]).toMatchObject({ sentence: 'A schedule started this task', posture: 'read_only', model: 'openai/gpt-6.1' })
    expect(r2.find((r) => r.kind === 'model')).toMatchObject({ sentence: 'The model was changed', modelFrom: 'anthropic/claude-sonnet-5-5', model: 'openai/gpt-6.1' })
    const r1 = (await steps(audit, { runId: 'r1' })).rows
    expect(r1[0]).toMatchObject({ sentence: 'You started this task', posture: 'ask_first', model: 'anthropic/claude-sonnet-5-5' })
    expect(JSON.stringify(r1.map((r) => r.sentence))).not.toMatch(/claude-sonnet|gpt-6|anthropic\//)
  })

  it('step rows carry the same decisions as Activity (one source of truth)', async () => {
    const { audit, activity } = setup()
    const rows = (await steps(audit, { runId: 'r1' })).rows.filter((r) => r.action && r.decision)
    const entries = ((await activity.handlers['activity.list']({ includeQuiet: true, filters: { chatId: ['c1'] } })) as { entries: Array<{ id: string; decision: string; sentence: string }> }).entries.filter((e) => e.id.startsWith('r1:'))
    for (const e of entries) {
      const row = rows.find((r) => r.id === e.id)
      if (row) {
        expect(row.decision, e.id).toBe(e.decision)
      }
    }
    expect(rows.find((r) => r.sentence === 'Paid €352')).toBeTruthy()
  })
})

describe('audit.steps: filters, paging, quiet steps', () => {
  it('filters by action group, decision and site, and finds words in a step or its target', async () => {
    const { audit } = setup()
    expect((await steps(audit, { runId: 'r1', filters: { kind: ['files'] } })).rows.map((r) => r.kind)).toEqual(['upload', 'download'])
    expect((await steps(audit, { runId: 'r1', filters: { decision: ['blocked'] } })).rows.map((r) => r.decision)).toEqual(['blocked'])
    expect((await steps(audit, { runId: 'r1', filters: { decision: ['asked'] } })).rows.map((r) => r.kind).sort()).toEqual(['approval.answered', 'approval.asked', 'click'].sort())
    expect((await steps(audit, { runId: 'r1', filters: { site: ['booking.com'] } })).rows.every((r) => r.site === 'booking.com')).toBe(true)
    expect((await steps(audit, { runId: 'r1', query: 'guests' })).rows.map((r) => r.kind)).toEqual(['select']) // the control's own label
  })

  it('hides quiet steps (looks, scrolls, housekeeping) only when asked to', async () => {
    const { audit } = setup()
    const all = await steps(audit, { runId: 'r1' })
    const loud = await steps(audit, { runId: 'r1', includeQuiet: false })
    expect(all.rows.some((r) => r.quiet)).toBe(true)
    expect(loud.rows.some((r) => r.quiet)).toBe(false)
    expect(loud.total).toBeLessThan(all.total)
    expect(all.rows.find((r) => r.kind === 'snapshot')!.quiet).toBe(true)
    expect(all.rows.find((r) => r.kind === 'scroll')!.quiet).toBe(true)
  })

  it('pages by offset and offers facets for the chips', async () => {
    const { audit } = setup()
    const a = await steps(audit, { runId: 'r1', limit: 10 })
    expect(a.rows.length).toBe(10)
    expect(a.nextCursor).toBe('10')
    const b = await steps(audit, { runId: 'r1', limit: 10, cursor: a.nextCursor })
    expect(b.rows[0]!.id).not.toBe(a.rows[0]!.id)
    expect(b.total).toBe(a.total)
    expect(a.facets.groups.find((g) => g.id === 'navigate')!.count).toBe(1)
    expect(a.facets.decisions.map((d) => d.id)).toEqual(['allowed', 'asked', 'blocked', 'quarantined'])
    expect(a.facets.sites.map((s) => s.host)).toContain('booking.com')
  })

  it('answers not_found for a session the window cannot see', async () => {
    const { audit } = setup()
    await expect(audit.handlers['audit.steps']({ runId: 'r3' }, { profileId: 'p1' })).rejects.toThrow(/not_found/)
    await expect(audit.handlers['audit.steps']({ runId: 'nope' })).rejects.toThrow(/not_found/)
  })
})

describe('masking: no typed value, password, card number or vault secret in a row or an export', () => {
  it('shows a typed or filled value as dots with the field’s name, and nothing else', async () => {
    const { audit } = setup()
    const rows = (await steps(audit, { runId: 'r1' })).rows
    const typed = rows.find((r) => r.kind === 'type')!
    expect(typed).toMatchObject({ sentence: 'Typed ••• into textbox “Email”', masked: true, target: { role: 'textbox', name: 'Email' } })
    expect(rows.find((r) => r.kind === 'fill')).toMatchObject({ sentence: 'Filled 3 fields (•••)', masked: true })
    expect(rows.find((r) => r.kind === 'vault_fill')).toMatchObject({ vault: 'login' })
  })

  it('never carries what an approval or a step held, in a row or in the JSON or CSV export', async () => {
    const { audit, store } = setup()
    // a model- or page-supplied text in places the log must not read, and a value the scrubber knows
    store.appendEvent({ runId: 'r1', chatId: 'c1', seq: 900, at: T0 + 60_000, type: 'notice', level: 'error', tpl: 'notice.run_failed', values: { detail: 'hunter2 is the password' } } as RunEvent)
    const rows = (await steps(audit, { runId: 'r1' })).rows
    expect(JSON.stringify(rows)).not.toMatch(/SECRET-TYPED-TEXT|hunter2/)
    const json = (await audit.handlers['audit.exportLog']({ scope: { all: true }, format: 'json' })) as { text: string; fileName: string; mediaType: string; count: number }
    expect(json.mediaType).toBe('application/json')
    expect(json.text).not.toMatch(/SECRET-TYPED-TEXT|hunter2/)
    const csv = (await audit.handlers['audit.exportLog']({ scope: { all: true }, format: 'csv' })) as { text: string; fileName: string }
    expect(csv.fileName).toMatch(/\.csv$/)
    expect(csv.text).not.toMatch(/SECRET-TYPED-TEXT|hunter2/)
    // the last column is the sentence's stable id (the English "what" stays beside it): an export is machine-stable
    expect(csv.text.split('\r\n')[0]).toBe('time,into the run (s),session,site,group,what,target,decision,decided by,rules,safety check,helper,model,run,step,what id')
  })

  it('records where a step happened and to what, never a typed value, a query or a hash', () => {
    const facts = {
      tool: 'act', kind: 'type', effect: 'write', url: 'https://shop.example/account/login?token=abc123&next=/x#frag', origin: 'https://shop.example', text: 'my-secret-password',
      target: { ref: 'e1', role: 'textbox', name: 'Password', backendNodeId: 1, isCredentialField: true, isPaymentField: false, attrs: { id: 'pw', nameAttr: 'password' } },
    } as never
    const where = stepWhere(facts)
    expect(where).toEqual({ origin: 'https://shop.example', path: '/account/login', target: { role: 'textbox', name: 'Password', attrs: { id: 'pw', nameAttr: 'password' } } })
    expect(JSON.stringify(where)).not.toMatch(/my-secret-password|abc123|frag/)
    expect(stepSummary(facts)).not.toContain('my-secret-password')
    expect(stepWhere({ tool: 'goto', kind: 'navigate', effect: 'read', url: 'about:blank', destinationUrl: 'https://a.example/p?q=1' } as never)).toEqual({ dest: 'https://a.example', destPath: '/p' })
  })
})

describe('audit.export', () => {
  it('exports a session, what is shown, or everything; a session needs choosing', async () => {
    const { audit } = setup()
    const one = (await audit.handlers['audit.exportLog']({ scope: { runIds: ['r1'] }, format: 'json' })) as { text: string; count: number; fileName: string }
    expect(JSON.parse(one.text).sessions.length).toBe(1)
    expect(one.fileName).toBe('acira-audit-log-r1.json')
    const filtered = (await audit.handlers['audit.exportLog']({ scope: { run: { runId: 'r1', filters: { decision: ['blocked'] } } }, format: 'json' })) as { count: number }
    expect(filtered.count).toBe(1)
    const all = (await audit.handlers['audit.exportLog']({ scope: { all: true }, format: 'csv' }, { profileId: 'p1' })) as { text: string }
    expect(all.text).toContain('Lisbon hotel for March')
    expect(all.text).not.toContain('Bank statement') // another profile's task
    await expect(audit.handlers['audit.exportLog']({ scope: {}, format: 'json' })).rejects.toThrow(/invalid_export/)
  })

  it('tells an audit-log export from the one-run evidence export', () => {
    expect(isAuditLogExport({ scope: { all: true }, format: 'csv' })).toBe(true)
    expect(isAuditLogExport({ runId: 'r1', format: 'html' })).toBe(false)
    expect(isAuditLogExport(undefined)).toBe(false)
  })
})

describe('W-GAPS-C2: a browser prompt the task refused', () => {
  it('is one quiet Audit row each, with the catalog sentence and the site as its parameter', async () => {
    const { audit, store } = setup()
    store.appendEvent({ runId: 'r1', chatId: 'c1', seq: 901, at: T0 + 61_000, type: 'notice', level: 'info', tpl: 'notice.prompt_passkey', values: { site: 'shop.example', kind: 'passkey', first: true } } as RunEvent)
    store.appendEvent({ runId: 'r1', chatId: 'c1', seq: 902, at: T0 + 62_000, type: 'notice', level: 'info', tpl: 'notice.prompt_print', values: { site: 'shop.example', kind: 'print', first: false } } as RunEvent)
    const rows = (await audit.handlers['audit.steps']({ runId: 'r1', includeQuiet: true }) as { rows: Array<{ kind: string; sentence: string; quiet?: boolean; say?: { id: string; p?: Record<string, unknown> } }> }).rows
    const found = rows.filter((r) => r.say?.id.startsWith('say.notice.prompt_'))
    expect(found.map((r) => r.sentence)).toEqual([
      'shop.example asked for a passkey. The agent did not answer it; you can do that step yourself.',
      'shop.example tried to open the print dialog. The agent did not answer it; you can do that step yourself.',
    ])
    expect(found[0]).toMatchObject({ kind: 'notice', quiet: true, say: { id: 'say.notice.prompt_passkey', p: { site: 'shop.example' } } })
  })
})


// ---- ENTERPRISE control 1: who acted on every record, and the tamper-evident export -----------------------------------------------------------------------------------------------------
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ACTOR_KINDS } from '../../src/audit/actor'
import { bodyOfRow, buildExport, createExportWriter, GENESIS, journalBody, lineOf, sealRecord } from '../../src/audit/export-chain'
import { createExportStreamer } from '../../src/audit/export-stream'
import { person, system } from '../../src/audit/actor'
// the verifier is a plain script an administrator runs; the tests run the same code
// @ts-ignore: a plain script, no declaration file
import { collectFiles, verifyLines } from '../../scripts/verify-audit-export.mjs'

describe('ENTERPRISE 1a: every row says who acted and who approved', () => {
  const all = () => { const h = setup(); return h.audit.log.forExport({ all: true }).sessions }
  it('no row of any session lacks an actor, and the actor is one of the four kinds', () => {
    const sessions = all()
    const rows = sessions.flatMap((s) => s.rows)
    expect(rows.length).toBeGreaterThan(20)
    for (const r of rows) {
      expect(r.actor, `${r.kind} (${r.id})`).toBeTruthy()
      expect(ACTOR_KINDS).toContain(r.actor.kind)
      expect(r.actor.role).toBeTruthy()
    }
  })
  it('the agent names its connection and model, its role and the run; helpers carry their label; the vault is its own actor', () => {
    const rows = all().flatMap((s) => s.rows)
    const click = all().find((x) => x.session.runId === 'r1')!.rows.find((r) => r.kind === 'click' && r.action)!
    expect(click.actor).toMatchObject({ kind: 'agent', role: 'lead', runId: 'r1', chatId: 'c1', connection: 'anthropic/claude-sonnet-5-5' })
    const helper = rows.find((r) => r.kind === 'read' && r.worker && r.actor.runId === 'r1')!
    expect(helper.actor).toMatchObject({ kind: 'agent', role: 'helper', helper: 'Price checker' })
    expect(rows.find((r) => r.kind === 'vault_fill')!.actor.kind).toBe('vault')
  })
  it('who started, who answered, who stopped', () => {
    const sessions = all()
    const r1 = sessions.find((s) => s.session.runId === 'r1')!.rows
    expect(r1.find((r) => r.kind === 'run.started')!.actor).toMatchObject({ kind: 'person', role: 'panel' })
    const answered = r1.find((r) => r.kind === 'approval.answered')!
    expect(answered.actor).toMatchObject({ kind: 'person', role: 'phone' })
    expect(answered.approvedBy).toMatchObject({ by: 'person_phone' })
    expect(r1.find((r) => r.kind === 'approval.asked')!.actor.kind).toBe('system')
    expect(r1.find((r) => r.kind === 'quarantine.decided')!.actor).toMatchObject({ kind: 'system', role: 'quarantine' })
    expect(r1.find((r) => r.kind === 'takeover' && r.say?.id === 'say.audit.takeover_back')!.actor.kind).toBe('person')
    expect(r1.find((r) => r.kind === 'stop')!.actor.kind).toBe('person')
    const r2 = sessions.find((s) => s.session.runId === 'r2')!.rows
    expect(r2.find((r) => r.kind === 'run.started')!.actor).toMatchObject({ kind: 'system', role: 'schedule' })
  })
  it('an allowed step names the kind of rule behind it, with the rule ids', () => {
    const rows = all().flatMap((s) => s.rows)
    const allowed = rows.find((r) => r.kind === 'click' && r.decision === 'allowed')!
    expect(allowed.approvedBy?.by).toBe('engine_default')
    expect(allowed.approvedBy?.ruleIds?.[0]).toMatch(/^default\./)
    const asked = rows.find((r) => r.decision === 'asked_allowed')
    if (asked) expect(['person_here', 'person_phone']).toContain(asked.approvedBy?.by)
    const blocked = rows.find((r) => r.decision === 'blocked')!
    expect(blocked.approvedBy).toBeUndefined()
  })
})

describe('ENTERPRISE 1b: the tamper-evident export', () => {
  const scrub = (t: string) => t.replace(/hunter2/g, '[redacted]')
  const bodies = () => { const h = setup(); return h.audit.log.forExport({ all: true }).sessions.flatMap(({ session, rows }) => rows.map((r) => bodyOfRow(r, session, scrub))) }
  const file = (text: string, name = 'x.ndjson') => [{ name, text }]

  it('an export verifies, is opened and closed, and carries who acted', () => {
    const out = buildExport(bodies(), { now: T0 + 5 * 86_400_000 })
    const v = verifyLines(file(out.text), { anchored: true })
    expect(v.ok).toBe(true)
    expect(v.records).toBe(out.count + 2)
    const lines = out.text.trim().split('\n').map((l) => JSON.parse(l))
    expect(lines[0]).toMatchObject({ v: 1, n: 1, kind: 'export.opened', prev: GENESIS })
    expect(lines.at(-1)).toMatchObject({ kind: 'export.closed', detail: { records: out.count } })
    expect(lines.every((l) => l.actor && l.hash && l.prev)).toBe(true)
  })
  it('holds no typed value, no secret, no page content', () => {
    const out = buildExport(bodies(), { now: T0 })
    expect(out.text).not.toContain('SECRET-TYPED-TEXT')
    expect(out.text).not.toContain('hunter2')
    expect(out.text).not.toMatch(/"(?:value|text|password|cookie)"\s*:/)
  })
  it('changing one line fails, and names the line', () => {
    const out = buildExport(bodies(), { now: T0 })
    const lines = out.text.trim().split('\n')
    const k = 7
    lines[k] = lines[k]!.replace(/"decision":"[a-z_]+"/, '"decision":"allowed"').replace('"what":"', '"what":"X')
    const v = verifyLines(file(lines.join('\n') + '\n'))
    expect(v).toMatchObject({ ok: false, line: k + 1 })
    expect(v.why).toMatch(/changed/)
  })
  it('removing a line, adding a line, swapping two lines, cutting the head or the tail each fail', () => {
    const out = buildExport(bodies(), { now: T0 })
    const lines = out.text.trim().split('\n')
    const run = (l: string[]) => verifyLines(file(l.join('\n') + '\n'), { anchored: true })
    expect(run([...lines.slice(0, 5), ...lines.slice(6)])).toMatchObject({ ok: false, line: 6 })
    expect(run([...lines.slice(0, 5), lines[3]!, ...lines.slice(5)]).ok).toBe(false)
    const swapped = [...lines]; [swapped[4], swapped[5]] = [swapped[5]!, swapped[4]!]
    expect(run(swapped)).toMatchObject({ ok: false, line: 5 })
    expect(run(lines.slice(1)).ok).toBe(false)
    expect(run(lines.slice(0, -1)).why).toMatch(/closing record/)
    expect(run(lines.slice(0, -3)).why).toMatch(/closing record/)
    expect(run(['not json', ...lines.slice(1)])).toMatchObject({ ok: false, line: 1 })
  })
  it('a line that is not an acira record, an extra key and a changed hash are caught', () => {
    const out = buildExport(bodies(), { now: T0 })
    const lines = out.text.trim().split('\n')
    const at = JSON.parse(lines[3]!)
    at.extra = 1
    expect(verifyLines(file([...lines.slice(0, 3), JSON.stringify(at), ...lines.slice(4)].join('\n'))).why).toMatch(/unknown key/)
  })
})

describe('ENTERPRISE 1b: the continuous writer (a folder, one file per day, rotation, a size cap)', () => {
  const dirs: string[] = []
  const tmpdir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'acira-exp-')); dirs.push(d); return d }
  const body = (i: number, t = T0) => journalBody(t + i, 'test.record', system('engine'), `record ${i}`, { i })
  afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })
  const verifyDir = (d: string) => verifyLines(collectFiles([d]))

  it('writes one file per day and keeps ONE chain across them', () => {
    const d = tmpdir()
    let t = T0
    const w = createExportWriter({ dir: d, now: () => t, maxFileBytes: 1_000_000, keepFiles: 50 })
    w.append([body(1), body(2)])
    t += 86_400_000
    w.append([body(3)])
    const files = fs.readdirSync(d).filter((f) => f.endsWith('.ndjson')).sort()
    expect(files).toEqual(['acira-audit-2026-11-21-01.ndjson', 'acira-audit-2026-11-22-01.ndjson'])
    expect(verifyDir(d)).toMatchObject({ ok: true })
    expect(w.head().n).toBe(6) // continued, 2 records | rotated, continued, 1 record
  })
  it('starts a new file past the size cap, and a restart carries on from the head file', () => {
    const d = tmpdir()
    const w = createExportWriter({ dir: d, now: () => T0, maxFileBytes: 600, keepFiles: 50 })
    for (let i = 0; i < 12; i++) w.append([body(i)])
    expect(fs.readdirSync(d).filter((f) => f.endsWith('.ndjson')).length).toBeGreaterThan(2)
    const before = w.head()
    const again = createExportWriter({ dir: d, now: () => T0 + 1000, maxFileBytes: 600, keepFiles: 50 })
    expect(again.head()).toEqual(before)
    again.append([body(99)])
    expect(verifyDir(d)).toMatchObject({ ok: true })
  })
  it('a removed or changed record in the folder is found, in the right file and line; an extra file is a gap', () => {
    const d = tmpdir()
    const w = createExportWriter({ dir: d, now: () => T0, maxFileBytes: 1800, keepFiles: 50 })
    for (let i = 0; i < 16; i++) w.append([body(i)])
    const files = fs.readdirSync(d).filter((f) => f.endsWith('.ndjson')).sort()
    const sizes = files.map((x) => fs.readFileSync(path.join(d, x), 'utf8').trim().split('\n').length)
    const k = sizes.indexOf(Math.max(...sizes))
    const mid = path.join(d, files[k]!)
    const lines = fs.readFileSync(mid, 'utf8').trim().split('\n')
    expect(lines.length).toBeGreaterThanOrEqual(4)
    fs.writeFileSync(mid, [...lines.slice(0, 1), ...lines.slice(2)].join('\n') + '\n')
    const v = verifyDir(d)
    expect(v.ok).toBe(false)
    expect(v.file).toBe(files[k])
    expect(v.line).toBe(2)
  })
  it('old files past keepFiles are deleted; what is left still verifies and says where the chain starts', () => {
    const d = tmpdir()
    const w = createExportWriter({ dir: d, now: () => T0, maxFileBytes: 400, keepFiles: 2 })
    for (let i = 0; i < 14; i++) w.append([body(i)])
    expect(fs.readdirSync(d).filter((f) => f.endsWith('.ndjson')).length).toBeLessThanOrEqual(3)
    const v = verifyDir(d)
    expect(v.ok).toBe(true)
    expect(v.warnings.join(' ')).toMatch(/earlier files are not here/)
  })
  it('removing the end is caught when the collector knows the last record it saw', () => {
    const d = tmpdir()
    const w = createExportWriter({ dir: d, now: () => T0, maxFileBytes: 1_000_000, keepFiles: 50 })
    w.append([body(1), body(2), body(3)])
    const head = w.head()
    const f = path.join(d, fs.readdirSync(d).find((x) => x.endsWith('.ndjson'))!)
    const lines = fs.readFileSync(f, 'utf8').trim().split('\n')
    fs.writeFileSync(f, lines.slice(0, -1).join('\n') + '\n')
    expect(verifyLines(collectFiles([d]), { count: head.n, head: head.hash }).why).toMatch(/end was cut off/)
  })
  it('the streamer writes each row once, and only what is new on the next flush', () => {
    const d = tmpdir()
    const h = setup()
    const w = createExportWriter({ dir: d, now: () => T0, maxFileBytes: 1_000_000, keepFiles: 50 })
    const s = createExportStreamer({ writer: () => w, rowsOfRun: (id) => h.audit.log.forExport({ runIds: [id] }).sessions[0], scrub: (t) => t })
    h.store.repo<Row>('runs').put({ id: 'r9', chatId: 'c1', state: 'running', startedAt: T0 + 399_000_000, homeProfileId: 'p1', posture: 'ask_first', principal: { kind: 'agent', chatId: 'c1' } })
    s.touch('r1'); s.touch('r9'); s.flush()
    const first = w.head().n
    s.touch('r1'); s.touch('r9'); s.flush()
    expect(w.head().n).toBe(first) // nothing new: nothing written
    h.emit('r9', 'c1', T0 + 400_000_000, { type: 'notice', level: 'error', tpl: 'notice.provider_unavailable' })
    s.touch('r9'); s.flush()
    expect(w.head().n).toBe(first + 1)
    const v = verifyDir(d)
    expect(v.ok).toBe(true)
    s.dispose()
  })
  it('RULED 25 Dec 2026 (R1, R2): a scheduled run that needs the person was stopped by the engine, not by their Stop; Run now says the person ran it', () => {
    const h = setup()
    const run = (id: string, fired: Record<string, unknown>, end: Array<Record<string, unknown>>) => {
      h.store.repo<Row>('runs').put({ id, chatId: 'c1', state: 'stopped', startedAt: T0 + 399_000_000, homeProfileId: 'p1', posture: 'ask_first', principal: { kind: 'schedule', scheduleId: 's1' } })
      for (const e of [{ type: 'schedule.fired', scheduleId: 's1', ...fired }, ...end]) h.emit(id, 'c1', T0 + 400_000_000, e)
      return h.audit.log.forExport({ runIds: [id] }).sessions[0]!.rows
    }
    const rows = run('r9', {}, [{ type: 'run.state', state: 'stopping', reason: 'needs_you' }, { type: 'run.state', state: 'stopped' }])
    const stop = rows.find((r) => r.kind === 'stop')!
    expect(JSON.stringify(stop)).toContain('A step needed your OK and nobody was there to ask, so the task stopped')
    expect(stop.actor.role).toBe('engine')
    expect(JSON.stringify(rows)).not.toContain('Stop was pressed')
    expect(JSON.stringify(rows)).toContain('A schedule started this task')
    expect(JSON.stringify(run('r10', { attended: true }, []))).toContain('You ran this scheduled task yourself')
  })
  it('the writer never throws into the agent when the folder cannot be written', () => {
    const f = path.join(tmpdir(), 'a-file')
    fs.writeFileSync(f, 'x')
    const w = createExportWriter({ dir: path.join(f, 'inside'), now: () => T0, maxFileBytes: 1000, keepFiles: 5 })
    expect(w.append([body(1)])).toBe(false)
  })
  it('records are sealed in a fixed key order (the line is the same however it was built)', () => {
    const a = sealRecord(journalBody(T0, 'k', person('panel'), 'w'), 1, GENESIS)
    expect(lineOf(a).startsWith('{"v":1,"n":1,"at":')).toBe(true)
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/)
  })
})

// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-5: Activity (every action and decision across tasks, read-only, template-only) and the "what would this rule have changed" list.
import { describe, expect, it } from 'vitest'
import type { ApprovalRequest, QuarantineCaseSummary, RunEvent, StepEvent } from '../../src/contracts'
import { createActivityIpc } from '../../src/audit/activity-ipc'
import { csvCell } from '../../src/audit/activity'
import { createPolicyEngine, createRulesIpc } from '../../src/policy'
import { MemStore } from '../runtime/helpers'

type Row = Record<string, unknown> & { id: string }
const T0 = Date.UTC(2026, 10, 21, 12, 0, 0)
const PROFILE = { profileId: 'p1', label: 'Work', name: 'Work', home: true } as never

const step = (over: Partial<StepEvent>): StepEvent => ({ workerId: 'root', tool: 'act', kind: 'click', profile: PROFILE, summary: 'Clicked button “Go”', delivery: 'done', origin: 'https://booking.com', ...over })
const approval = (over: Partial<ApprovalRequest>): ApprovalRequest =>
  ({ id: 'ap1', runId: 'r1', workerId: 'root', principal: { kind: 'user' }, profile: PROFILE, actionClass: 'purchase', tpl: 'approval.purchase', values: {}, origin: 'https://booking.com', ruleIds: ['default.ask_first.purchase'], whyTpl: 'why', digest: 'd', choices: [], notInRequest: false, ...over }) as ApprovalRequest

function setup() {
  const store = new MemStore()
  const chats = store.repo<Row>('chats')
  const runs = store.repo<Row>('runs')
  const frames = store.repo<Row>('frames')
  const seqs = new Map<string, number>()
  const emit = (runId: string, chatId: string, at: number, e: Record<string, unknown>) => {
    const seq = (seqs.get(runId) ?? 0) + 1
    seqs.set(runId, seq)
    store.appendEvent({ runId, chatId, seq, at, ...e } as RunEvent)
    return seq
  }
  // chat 1 (profile p1): a hotel booking: looked at the page, filled a form, used a saved login, was asked about paying (allowed after 12 s), then a blocked message
  chats.put({ id: 'c1', title: 'Lisbon hotel for March', createdAt: T0, updatedAt: T0, homeProfileId: 'p1' })
  runs.put({ id: 'r1', chatId: 'c1', state: 'done', startedAt: T0, endedAt: T0 + 120_000, homeProfileId: 'p1' })
  emit('r1', 'c1', T0 + 1000, { type: 'step', step: step({ kind: 'snapshot', actionClass: 'read', verdict: 'allow', decidedBy: 'rule', summary: 'Looked at the page' }) })
  emit('r1', 'c1', T0 + 2000, { type: 'step', step: step({ kind: 'fill', actionClass: 'input_text', verdict: 'allow', decidedBy: 'rule', summary: 'Filled the “Full name” field' }) })
  emit('r1', 'c1', T0 + 3000, { type: 'step', step: step({ kind: 'vault_fill', actionClass: 'credential_fill', verdict: 'allow', decidedBy: 'rule', summary: 'Filled a saved login or card (Booking, m•••@gmail.com)', sent: { host: 'booking.com', typedBytes: 0, urlBytes: 0, vault: 'login' } }) })
  emit('r1', 'c1', T0 + 10_000, { type: 'approval.requested', approval: approval({ values: { amount: '€352', merchant: 'booking.com', text: 'SECRET-TYPED-TEXT' }, frameSeq: 3 }) })
  emit('r1', 'c1', T0 + 22_000, { type: 'approval.resolved', id: 'ap1', choice: 'allow_once', via: 'panel' })
  emit('r1', 'c1', T0 + 23_000, { type: 'step', step: step({ actionClass: 'purchase', verdict: 'ask', decidedBy: 'user', ruleIds: ['default.ask_first.purchase'], summary: 'Clicked button “Pay now”', frameSeq: 3 }) })
  emit('r1', 'c1', T0 + 30_000, { type: 'step', step: step({ actionClass: 'send_message', verdict: 'block', decidedBy: 'rule', ruleIds: ['u_rule1'], delivery: 'not_sent', summary: 'Clicked button “Send”' }) })
  emit('r1', 'c1', T0 + 40_000, { type: 'receipt', receipt: { durationMs: 40_000, steps: 6, approvals: 1, blocked: 1, autoCleared: 0, asked: 1, profilesUsed: [], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0, leaves: { sites: [], pageRequests: 'not_measured', model: { provider: 'anthropic/claude-sonnet-5-5', local: false } } } })
  frames.put({ id: 'r1:3', runId: 'r1', chatId: 'c1', seq: 3, tabId: 't1', at: T0 + 10_000, kind: 'approval', box: { x: 10, y: 20, width: 100, height: 30 }, capture: { imageW: 1000, imageH: 600 }, path: 'x', bytes: 10 })
  // chat 2 (profile p1): a page tried to give instructions: the safety check stopped it
  chats.put({ id: 'c2', title: 'Unsubscribe from newsletters', createdAt: T0 + 1, updatedAt: T0 + 1, homeProfileId: 'p1' })
  runs.put({ id: 'r2', chatId: 'c2', state: 'done', startedAt: T0 + 86_400_000, endedAt: T0 + 86_460_000, homeProfileId: 'p1' })
  const q: QuarantineCaseSummary = { caseId: 'q1', workerId: 'root', profile: PROFILE, triggers: ['injection_tripwire', 'unknown_action'], decision: { outcome: 'block', ruleIds: [], tpl: 'q', caseId: 'q1' }, decidedBy: 'engine', latencyMs: 812 }
  emit('r2', 'c2', T0 + 86_401_000, { type: 'quarantine.decided', summary: q })
  emit('r2', 'c2', T0 + 86_401_500, { type: 'step', step: step({ actionClass: 'submit_form', verdict: 'block', decidedBy: 'quarantine_engine', delivery: 'not_sent', origin: 'https://newsletter-deals.io', summary: 'Clicked button “Export contacts”' }) })
  // chat 3 (profile p2): another profile's task; a denied question
  chats.put({ id: 'c3', title: 'Bank statement', createdAt: T0 + 2, updatedAt: T0 + 2, homeProfileId: 'p2' })
  runs.put({ id: 'r3', chatId: 'c3', state: 'done', startedAt: T0 + 172_800_000, endedAt: T0 + 172_900_000, homeProfileId: 'p2' })
  emit('r3', 'c3', T0 + 172_801_000, { type: 'approval.requested', approval: approval({ id: 'ap3', runId: 'r3', actionClass: 'transfer', values: { amount: '€900' }, origin: 'https://bank.example' }) })
  emit('r3', 'c3', T0 + 172_805_000, { type: 'approval.resolved', id: 'ap3', choice: 'deny', via: 'phone' })
  emit('r3', 'c3', T0 + 172_806_000, { type: 'step', step: step({ actionClass: 'transfer', verdict: 'ask', decidedBy: 'phone', delivery: 'not_sent', origin: 'https://bank.example', summary: 'Clicked button “Send money”' }) })
  // the person's own rule change
  const revisions = store.repo<Row>('rule_revisions')
  revisions.put({ id: 'u_rule1@1', ruleId: 'u_rule1', revision: 1, rule: { id: 'u_rule1', layer: 'user', scope: 'website', origin: 'https://booking.com', actionClass: 'send_message', decision: 'block', locked: false, source: 'user', revision: 1, createdAt: T0 }, change: 'created', by: 'user', at: T0 + 500 })

  const exportRun = async (runId: string) => ({ version: 1, runId })
  const { handlers, index } = createActivityIpc({ store, scrub: (t) => t.replace(/hunter2/g, '[redacted]'), rules: () => [{ id: 'u_rule1', layer: 'user', decision: 'block', actionClass: 'send_message', origin: 'https://booking.com' }], now: () => T0 + 999_999_999, exportRun })
  return { store, runs, handlers, index, emit }
}

type List = { entries: Array<{ id: string; at: number; site: string; kind: string; sentence: string; decision: string; decidedBy: Record<string, any>; quarantine?: { outcome: string; triggers: string[] }; evidenceId?: string; taskTitle: string; model?: string; vault?: string; quiet?: boolean }>; nextCursor?: string; total: number; facets?: { sites: Array<{ host: string; count: number }>; tasks: Array<{ chatId: string; count: number }> } }
const list = async (h: ReturnType<typeof setup>['handlers'], payload: unknown = {}, scope?: { profileId?: string }): Promise<List> => (await h['activity.list'](payload, scope)) as List

describe('activity.list', () => {
  it('lists every action and decision across tasks, newest first, without the steps that only looked at a page', async () => {
    const { handlers } = setup()
    const out = await list(handlers)
    // every task's decisions are there: paid after a question, a blocked message, the safety check's stop, a saved login, a denied transfer, and the person's own rule
    expect(out.entries.map((e) => e.decision).sort()).toEqual(['asked_allowed', 'asked_denied', 'allowed', 'blocked', 'password_filled', 'quarantined', 'rule_changed'].sort())
    const times = out.entries.map((e) => e.at)
    expect(times).toEqual([...times].sort((a, b) => b - a))
    expect(out.entries.some((e) => e.sentence === 'Looked at the page')).toBe(false) // quiet: listed only when asked for
    expect((await list(handlers, { includeQuiet: true })).entries.some((e) => e.sentence === 'Looked at the page')).toBe(true)
  })

  it('says what decided and who answered: a rule, the safety check, you (with how long it waited and where)', async () => {
    const { handlers } = setup()
    const out = await list(handlers)
    const paid = out.entries.find((e) => e.sentence.startsWith('Paid'))!
    expect(paid).toMatchObject({ decision: 'asked_allowed', site: 'booking.com', kind: 'purchase', taskTitle: 'Lisbon hotel for March', model: 'anthropic/claude-sonnet-5-5' })
    expect(paid.sentence).toBe('Paid €352')
    expect(paid.decidedBy.user).toEqual({ surface: 'panel', waitedMs: 12_000 })
    expect(paid.decidedBy.rules).toEqual([{ id: 'default.ask_first.purchase', layer: 'default', decision: 'ask' }])
    expect(paid.evidenceId).toBe('r1:3')

    const blocked = out.entries.find((e) => e.kind === 'send_message')!
    expect(blocked.decision).toBe('blocked')
    expect(blocked.decidedBy.rules).toEqual([{ id: 'u_rule1', layer: 'user', decision: 'block' }]) // the person's own rule

    const quarantined = out.entries.find((e) => e.decision === 'quarantined')!
    expect(quarantined).toMatchObject({ site: 'newsletter-deals.io' })
    expect(quarantined.quarantine).toMatchObject({ outcome: 'block', triggers: ['injection_tripwire', 'unknown_action'] })
    expect(quarantined.decidedBy.engine).toBe(true)

    const filled = out.entries.find((e) => e.decision === 'password_filled')!
    expect(filled).toMatchObject({ vault: 'login', kind: 'credential_fill' })

    const denied = out.entries.find((e) => e.decision === 'asked_denied')!
    expect(denied.decidedBy.user).toMatchObject({ surface: 'phone' })
  })

  it("lists the person's own rule changes, with no task", async () => {
    const { handlers } = setup()
    const out = await list(handlers)
    const change = out.entries.find((e) => e.kind === 'rule_change')!
    expect(change).toMatchObject({ decision: 'rule_changed', sentence: 'Added a rule: Send a message on booking.com is Block', site: 'booking.com', taskTitle: '' })
  })

  it('filters by site, kind, decision, task, date and text (accents and case ignored)', async () => {
    const { handlers } = setup()
    expect((await list(handlers, { filters: { site: 'booking.com' } })).entries.every((e) => e.site === 'booking.com')).toBe(true)
    expect((await list(handlers, { filters: { kind: ['purchase', 'transfer'] } })).entries.map((e) => e.kind).sort()).toEqual(['purchase', 'transfer'])
    expect((await list(handlers, { filters: { decision: 'blocked' } })).entries.map((e) => e.decision)).toEqual(['blocked'])
    expect((await list(handlers, { filters: { decision: ['asked'] } })).entries.map((e) => e.decision).sort()).toEqual(['asked_allowed', 'asked_denied'])
    expect((await list(handlers, { filters: { decision: 'quarantined' } })).entries).toHaveLength(1)
    expect((await list(handlers, { filters: { chatId: 'c2' } })).entries.map((e) => e.taskTitle)).toEqual(['Unsubscribe from newsletters'])
    expect((await list(handlers, { filters: { from: T0 + 86_000_000, to: T0 + 100_000_000 } })).entries).toHaveLength(1)
    expect((await list(handlers, { query: 'LISBON  paid' })).entries.map((e) => e.sentence)).toEqual(['Paid €352'])
    expect((await list(handlers, { query: 'newsletter' })).entries).toHaveLength(1) // the site and the task title are searched too
  })

  it('the kind filter for reads lists the quiet steps too', async () => {
    const { handlers } = setup()
    expect((await list(handlers, { filters: { kind: 'read' } })).entries.map((e) => e.sentence)).toEqual(['Looked at the page'])
  })

  it('pages newest first with a cursor: every entry exactly once, a short page has no cursor', async () => {
    const { handlers } = setup()
    const all = await list(handlers, { limit: 200 })
    expect(all.nextCursor).toBeUndefined()
    const seen: string[] = []
    let cursor: string | undefined
    for (let i = 0; i < 20; i++) {
      const page = await list(handlers, { limit: 2, ...(cursor ? { cursor } : {}) })
      expect(page.entries.length).toBeLessThanOrEqual(2)
      expect(page.total).toBe(all.total)
      seen.push(...page.entries.map((e) => e.id))
      cursor = page.nextCursor
      if (!cursor) break
    }
    expect(seen).toEqual(all.entries.map((e) => e.id))
    expect(new Set(seen).size).toBe(seen.length)
  })

  it('answers the filter menus: the sites and the 20 most recent tasks', async () => {
    const { handlers } = setup()
    const out = await list(handlers, { facets: true })
    expect(out.facets!.sites.map((s) => s.host)).toContain('booking.com')
    expect(out.facets!.tasks.map((t) => t.chatId)).toEqual(['c3', 'c2', 'c1'])
  })

  it("is limited to the asking profile's tasks", async () => {
    const { handlers } = setup()
    const p2 = await list(handlers, {}, { profileId: 'p2' })
    expect([...new Set(p2.entries.filter((e) => e.taskTitle).map((e) => e.taskTitle))]).toEqual(['Bank statement'])
    expect(p2.entries.some((e) => e.taskTitle === 'Bank statement')).toBe(true)
    expect(p2.entries.some((e) => e.taskTitle === 'Lisbon hotel for March')).toBe(false)
    const p1 = await list(handlers, {}, { profileId: 'p1' })
    expect(p1.entries.some((e) => e.taskTitle === 'Bank statement')).toBe(false)
  })

  it('never carries a typed value, a secret or page text: only templates, scrubbed', async () => {
    const { handlers, emit } = setup()
    emit('r1', 'c1', T0 + 50_000, { type: 'step', step: step({ actionClass: 'click', verdict: 'allow', summary: 'Clicked button “hunter2 reveal”' }) })
    const everything = JSON.stringify((await list(handlers, { includeQuiet: true, limit: 200 })).entries)
    expect(everything).not.toContain('SECRET-TYPED-TEXT') // the question's typed text is not one of the keys it reads
    expect(everything).not.toContain('hunter2')
    expect(everything).toContain('[redacted]')
  })
})

describe('activity.get', () => {
  it('returns one entry with its recorded screenshot (id, highlighted box, picture size) and where it sits in the run', async () => {
    const { handlers } = setup()
    const got = (await handlers['activity.get']({ id: 'r1:6' })) as { ok: boolean; entry: { sentence: string }; detail: { evidence?: { seq: number; box: unknown; imageW: number }; offsetMs?: number } }
    expect(got.entry.sentence).toBe('Paid €352')
    expect(got.detail.evidence).toMatchObject({ seq: 3, box: { x: 10, y: 20, width: 100, height: 30 }, imageW: 1000 })
    expect(got.detail.offsetMs).toBe(23_000)
  })
  it('an unknown id is not found, and so is a task of another profile', async () => {
    const { handlers } = setup()
    await expect(handlers['activity.get']({ id: 'nope' })).rejects.toThrow(/not_found/)
    await expect(handlers['activity.get']({ id: 'r3:3' }, { profileId: 'p1' })).rejects.toThrow(/not_found/)
  })
})

describe('activity.export', () => {
  it('one task as JSON is the scrubbed audit.export of the run', async () => {
    const { handlers } = setup()
    const out = (await handlers['activity.export']({ runId: 'r1', format: 'json' })) as { ok: boolean; text: string; fileName: string }
    expect(JSON.parse(out.text)).toEqual({ version: 1, runId: 'r1' })
    expect(out.fileName).toBe('acira-activity-r1.json')
  })
  it('a date range as CSV or JSON holds the entries of that range, oldest first', async () => {
    const { handlers } = setup()
    const csv = (await handlers['activity.export']({ from: T0, to: T0 + 60_000, format: 'csv' })) as { text: string; count: number; mediaType: string }
    expect(csv.mediaType).toBe('text/csv')
    const lines = csv.text.trim().split('\r\n')
    // the last column is the sentence's stable id (the English "what" stays beside it): an export is machine-stable
    expect(lines[0]).toBe('time,task,site,kind,what,decision,decided by,answered,safety check,model,run,step,what id')
    expect(lines.length).toBe(csv.count + 1)
    expect(csv.text).toContain('Paid €352')
    expect(csv.text).toContain('12 s')
    const json = JSON.parse(((await handlers['activity.export']({ from: T0, to: T0 + 60_000 })) as { text: string }).text) as { version: number; entries: Array<{ at: number }> }
    expect(json.version).toBe(1)
    expect(json.entries.map((e) => e.at)).toEqual([...json.entries.map((e) => e.at)].sort((a, b) => a - b))
  })
  it('needs a task or a range, and a CSV cell cannot be a spreadsheet formula', async () => {
    const { handlers } = setup()
    await expect(handlers['activity.export']({})).rejects.toThrow(/invalid_export/)
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`)
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('+1')).toBe("'+1")
  })
})

describe('rules.backtest with the recent decided steps', () => {
  const run = (rule: Record<string, unknown>) => {
    const { index } = setup()
    const ipc = createRulesIpc({ service: createPolicyEngine(), recentSteps: () => index.recentDecided(200) })
    return ipc['rules.backtest'](rule)
  }
  it('lists WHICH past actions would change (site, sentence, was, would) and says when the rule loosens', async () => {
    const out = await run({ scope: 'website', origin: 'booking.com', actionClass: 'send_message', decision: 'ask' })
    expect(out.changed).toBe(0) // the past Block (the person's own rule) beats the new Ask
    const tighten = await run({ scope: 'general', actionClass: 'credential_fill', decision: 'ask' })
    expect(tighten).toMatchObject({ changed: 1, loosens: false, to: { ask: 1 } })
    expect(tighten.items[0]).toMatchObject({ site: 'booking.com', was: 'allow', would: 'ask' })
    const loosen = await run({ scope: 'website', origin: 'booking.com', actionClass: 'submit_form', decision: 'allow' })
    expect(loosen.changed).toBe(0)
  })
  it('a rule that stops asking is a loosening; a locked class cannot be allowed (a save would be refused), so nothing changes', async () => {
    const out = await run({ scope: 'general', actionClass: 'purchase', decision: 'allow' })
    expect(out.changed).toBe(0)
    const capped = await run({ scope: 'website', origin: 'booking.com', actionClass: 'purchase', decision: 'allow', amountCapMinor: 50000 })
    expect(capped).toMatchObject({ changed: 1, loosens: true, to: { allow: 1 } })
    expect(capped.items[0]).toMatchObject({ site: 'booking.com', was: 'ask', would: 'allow' })
    expect(capped.items[0]!.sentence).toBe('Paid €352')
  })
  it('matches the site: a rule for another site changes nothing; subdomains are covered by Ask / Block', async () => {
    expect((await run({ scope: 'website', origin: 'amazon.com', actionClass: 'purchase', decision: 'block' })).changed).toBe(0)
    expect((await run({ scope: 'website', origin: 'booking.com', actionClass: 'purchase', decision: 'block' })).changed).toBe(1)
  })
  it('editing the rule that made a Block: the edit applies to what it blocked', async () => {
    const out = await run({ id: 'u_rule1', scope: 'website', origin: 'https://booking.com', actionClass: 'send_message', decision: 'ask' })
    expect(out).toMatchObject({ changed: 1, loosens: true, to: { ask: 1 } })
    expect(out.items[0]).toMatchObject({ was: 'block', would: 'ask' })
  })
  it('an element rule is not checked', async () => {
    const out = await run({ scope: 'element', element: { origin: 'https://booking.com', role: 'button', namePattern: 'Pay now' }, actionClass: '*', decision: 'block' })
    expect(out.changed).toBe(0)
  })
})

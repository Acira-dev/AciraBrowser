// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// "What Acira used" (founder, 26 Nov): the vault, safety-check and hand-over rows lead with their icon, and the receipt under the answer says what the run used, from the run's own data.
import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProfileRef, RunEvent, StepEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { appStore } from '../state/app'
import { WorkLog } from './WorkLog'
import { UsedBlock, usedLines } from './UsedBlock'
import { protectionsUsed, stepProtection } from './protections'
import { receiptBreakdown } from './activity'
import { askedClass } from '../approvals/askedClass'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const step = (seq: number, over: Partial<StepEvent>): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'navigate', profile: HOME, summary: 's', delivery: 'done', ...over } })
const receipt = (secretsToAi: number) => ({ durationMs: 1000, steps: 4, approvals: 2, blocked: 0, autoCleared: 0, asked: 2, profilesUsed: [HOME], secretsToAi, sentWithoutOk: 0 as const, unknownOutcomes: 0 })
// FIX14: `source` says what the decision is about ('agent' = a STEP the agent tried and that was refused, 'effect' = a request to another site held inside an agent action's window, 'page' = a request a page made with no agent action open); a record without it is one written before the field existed
const decided = (seq: number, outcome: 'allow' | 'block', over: { source?: 'agent' | 'effect' | 'page'; decidedBy?: 'engine' | 'user' | 'stop' } = {}): RunEvent => ({ ...b(seq), type: 'quarantine.decided', summary: { caseId: `case-${seq}`, workerId: 'w0', profile: HOME, triggers: ['unknown_action'], decision: { outcome, ruleIds: ['A3'], tpl: 'quarantine.cleared', caseId: `case-${seq}` }, decidedBy: over.decidedBy ?? 'engine', latencyMs: 900, ...(over.source ? { source: over.source } : {}) } } as unknown as RunEvent)
const approval = (id: string, actionClass: string) => ({ id, runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' } as const, profile: HOME, actionClass: actionClass as 'purchase', tpl: 't', values: {}, origin: 'https://a.com', ruleIds: [], whyTpl: 'w', digest: 'd', choices: ['allow_once' as const], notInRequest: false })

const login = step(2, { tool: 'fill_saved_login', kind: 'vault_fill', actionClass: 'credential_fill', summary: 'Acira filled your saved login (o...@northgate.example) on partner-fx.test; the password is never shown', say: { id: 'say.step.vault.login_l', p: { account: 'o...@northgate.example', site: 'partner-fx.test' } } })
const totp = step(3, { tool: 'fill_saved_totp', kind: 'vault_fill', actionClass: 'credential_fill', summary: 'The vault typed your one-time code', say: { id: 'say.step.vault.totp_l', p: { account: 'o...@northgate.example', site: 'partner-fx.test' } } })
const card = step(4, { tool: 'fill_saved_card', kind: 'vault_fill', actionClass: 'card_fill', summary: 'Acira filled the saved card Visa ending 4242', say: { id: 'say.step.vault.card_l', p: { label: 'Visa ending 4242, Fixture Visa' } } })
const code = step(5, { tool: 'request_security_code', kind: 'meta', summary: 'Asked you to type the card security code', say: { id: 'say.step.vault.csc' } })

// RULED 14 Dec 2026 (founder: too much jargon, fold it): a live run's steps are folded by default; this file reads the rows of the person who chose "Expanded"
beforeEach(() => { resetRunsForTests(); setRegistryForTests(buildRegistry({})); appStore.set(s => ({ ...s, settings: { ...s.settings, 'behaviour.stepsExpanded': 'expanded' } })) })
afterEach(() => setRegistryForTests(undefined))
const load = (events: RunEvent[]) => { ingestEvents(events); return runsStore.get().runs.r1! }

describe('rows: the icon says which protection did the work', () => {
  it('classifies a step from its own data (tool, kind, decidedBy), never from its words', () => {
    const s = (e: RunEvent) => (e as { step: StepEvent }).step
    expect(stepProtection(s(login))).toBe('vault')
    expect(stepProtection(s(code))).toBe('hand')
    expect(stepProtection(s(step(9, { summary: 'anything', kind: 'click', decidedBy: 'quarantine_engine', delivery: 'not_sent', verdict: 'quarantine' })))).toBe('shield-alert')
    // a rule's block and an ordinary step keep their own look
    expect(stepProtection(s(step(9, { summary: 'The vault filled something', kind: 'click' })))).toBeUndefined()
    expect(stepProtection(s(step(9, { kind: 'click', decidedBy: 'rule', delivery: 'not_sent' })))).toBeUndefined()
  })

  it('shows the key on vault rows, the hand on the hand-over row, the warning shield on a stop by the check and on the careful line, the shield-check on a cleared check', () => {
    const run = load([
      { ...b(1), type: 'run.state', state: 'running' },
      login, totp, card, code,
      step(6, { summary: 'Tried to click Send', kind: 'click', decidedBy: 'quarantine_engine', verdict: 'quarantine', delivery: 'not_sent', ruleIds: ['A3'] }),
      { ...b(7), type: 'notice', level: 'warn', tpl: 'notice.careful', values: { origin: 'https://partner-fx.test' } } as RunEvent,
      { ...b(8), type: 'takeover', tabId: 't1', profile: HOME, state: 'requested', reason: 'card_code' } as RunEvent,
      decided(9, 'allow'),
    ])
    const { container } = render(<WorkLog run={run} />)
    const rows = [...container.querySelectorAll('li.ap-step')]
    // login, totp, card: the key; the card-code step and the takeover: the hand; the stop and the careful line: the warning shield
    // RULED 14 Dec 2026 (founder: too much jargon, fold it): the cleared check of a LIVE run is no row: it is counted in the one quiet "Safety checks" line
    const svg = (i: number) => rows[i]!.querySelector('.ap-step__icon svg')
    expect(rows).toHaveLength(7)
    expect(container.querySelector('[data-testid="protection-fold"]')!.textContent).toContain('1')
    for (const i of [0, 1, 2]) expect(svg(i), `row ${i}`).not.toBeNull()
    const names = rows.map((_, i) => svg(i)?.outerHTML ?? '')
    // the three vault rows share one icon, the two hand rows another, the two warning shields a third: distinct from each other
    expect(names[0]).toBe(names[1])
    expect(names[1]).toBe(names[2])
    expect(names[3]).toBe(names[6])
    expect(names[4]).toBe(names[5])
    expect(new Set([names[0], names[3], names[4]]).size).toBe(3)
  })
})

describe('"What Acira used" under the answer', () => {
  const finished = (extra: RunEvent[], secrets = 0) => (resetRunsForTests(), load)([{ ...b(1), type: 'run.state', state: 'running' }, ...extra, { ...b(30), type: 'receipt', receipt: receipt(secrets) } as RunEvent, { ...b(31), type: 'run.state', state: 'done' }])

  it('names exactly the vault items used, by their masked labels, and says the AI saw none of them', () => {
    const run = finished([login, totp, card])
    const lines = usedLines(run)
    expect(lines.map(l => l.key)).toEqual(['vault'])
    expect(lines[0]!.text).toBe('From Passwords & cards: your saved login (o...@northgate.example), a one-time code, and your card Visa ending 4242. The AI saw none of them.')
  })

  it('does not claim the AI saw nothing when the run measured a secret that reached it', () => {
    expect(usedLines(finished([login], 1))[0]!.text).toBe('From Passwords & cards: your saved login (o...@northgate.example).')
  })

  it('a vault step that did not go through is not a use', () => {
    const blocked = step(2, { tool: 'fill_saved_login', kind: 'vault_fill', delivery: 'not_sent', say: { id: 'say.step.vault.login_l', p: { account: 'x', site: 'y' } } })
    expect(protectionsUsed(finished([blocked])).vault).toEqual([])
  })

  it('counts the safety decisions; a block names itself and uses the warning wording', () => {
    const ok = usedLines(finished([decided(2, 'allow'), decided(3, 'allow')]))
    expect(ok.map(l => l.text)).toEqual(['Safety check: 2 steps checked and cleared.'])
    // RULED 10 Dec 2026 by the team: the agent's blocked count never includes the page's own held requests (the block here is a step the AGENT tried: source 'agent'; before, any block counted)
    const bad = usedLines(finished([decided(2, 'allow'), decided(3, 'allow'), decided(4, 'block', { source: 'agent' })]))
    expect(bad[0]!.text).toBe('Safety check: 2 steps checked and cleared and 1 blocked: it went beyond what you asked.')
    const careful = usedLines(finished([decided(2, 'allow'), { ...b(3), type: 'notice', level: 'warn', tpl: 'notice.careful', values: {} } as RunEvent]))
    expect(careful[0]!.text).toBe('Safety check: 1 step checked and cleared and Careful mode switched on.')
  })

  it('says how many times you were asked, by what, and that you typed the card code yourself', () => {
    const run = finished([
      { ...b(2), type: 'approval.requested', approval: approval('a1', 'credential_fill') }, { ...b(3), type: 'approval.resolved', id: 'a1', choice: 'allow_once', via: 'panel' } as RunEvent,
      { ...b(4), type: 'approval.requested', approval: approval('a2', 'purchase') }, { ...b(5), type: 'approval.resolved', id: 'a2', choice: 'allow_once', via: 'panel' } as RunEvent,
      { ...b(6), type: 'takeover', tabId: 't1', profile: HOME, state: 'handed_back', reason: 'card_code' } as RunEvent,
    ])
    expect(usedLines(run).map(l => l.text)).toEqual(['You were asked 2 times: before signing in and before placing an order. You typed the card’s security code yourself.'])
  })

  // R101 receipt (decision 6): only what Acira itself knows (values.savedLoginTo: its own vault put the saved login into this page) changes the words; the form's own fields never do
  const asked = (cls: string, values: Record<string, string | number | boolean> = {}) => usedLines(finished([
    { ...b(2), type: 'approval.requested', approval: { ...approval('a1', cls), values } }, { ...b(3), type: 'approval.resolved', id: 'a1', choice: 'allow_once', via: 'panel' } as RunEvent,
  ])).map(l => l.text)

  it('a click on a form after the vault put the saved login in says where it is sent; any other form stays "before submitting a form"', () => {
    expect(asked('submit_form', { savedLoginTo: 'partner-fx.test' })).toEqual(['You were asked 1 time: before sending your saved login to partner-fx.test.'])
    // the form's action goes to another site: that site is named
    expect(asked('submit_form', { savedLoginTo: 'login.evil.test' })).toEqual(['You were asked 1 time: before sending your saved login to login.evil.test.'])
    expect(asked('submit_form', {})).toEqual(['You were asked 1 time: before submitting a form.'])
    // what the page's own form looks like never changes the words
    for (const v of [{ formKind: 'signin' } as Record<string, string>, { formKind: 'signup' }, { form: 'Email: x, Password: (filled, hidden)' }, { form: 'Card number: (filled, hidden), Password: (filled, hidden)' }]) expect(asked('submit_form', v), JSON.stringify(v)).toEqual(['You were asked 1 time: before submitting a form.'])
    const run = finished([
      { ...b(2), type: 'approval.requested', approval: { ...approval('a1', 'submit_form'), values: { savedLoginTo: 'partner-fx.test' } } }, { ...b(3), type: 'approval.resolved', id: 'a1', choice: 'allow_once', via: 'panel' } as RunEvent,
      { ...b(4), type: 'approval.requested', approval: approval('a2', 'purchase') }, { ...b(5), type: 'approval.resolved', id: 'a2', choice: 'allow_once', via: 'panel' } as RunEvent,
    ])
    expect(usedLines(run).map(l => l.text)).toEqual(['You were asked 2 times: before sending your saved login to partner-fx.test and before placing an order.'])
  })

  it('the neighbours keep their own words, and a savedLoginTo on another class changes nothing', () => {
    expect(asked('send_message')).toEqual(['You were asked 1 time: before sending a message.'])
    expect(asked('delete')).toEqual(['You were asked 1 time: before deleting.'])
    expect(asked('post_public')).toEqual(['You were asked 1 time: before posting publicly.'])
    // FIX23: the receipt says the words of the question the person saw ("Place an order?"), not a different class word
    expect(asked('purchase')).toEqual(['You were asked 1 time: before placing an order.'])
    expect(asked('legal_assent')).toEqual(['You were asked 1 time: before agreeing or signing up.'])
    expect(asked('credential_fill')).toEqual(['You were asked 1 time: before signing in.'])
    for (const cls of ['delete', 'purchase', 'send_message', 'credential_fill']) expect(asked(cls, { savedLoginTo: 'partner-fx.test' }), cls).toEqual(asked(cls))
  })

  it('the approval card and the receipt choose from the same function, and only a plain host from the engine counts', () => {
    expect(askedClass('submit_form', { savedLoginTo: 'a.test' })).toBe('login_send')
    expect(askedClass('submit_form', { savedLoginTo: '<b>x</b>' })).toBe('submit_form')
    expect(askedClass('submit_form', { savedLoginTo: 5 })).toBe('submit_form')
    expect(askedClass('submit_form', { formKind: 'signin' })).toBe('submit_form')
    expect(askedClass('purchase', { savedLoginTo: 'a.test' })).toBe('purchase')
  })

  it('shows nothing for a run that used none of them, and at most three short lines for one that used all', () => {
    const { container } = render(<UsedBlock run={finished([step(2, { summary: 'Read the page', kind: 'read' })])} />)
    expect(container.querySelector('[data-testid="used"]')).toBeNull()
    const all = finished([login, decided(3, 'allow'), { ...b(4), type: 'approval.requested', approval: approval('a1', 'credential_fill') }, { ...b(5), type: 'approval.resolved', id: 'a1', choice: 'allow_once', via: 'panel' } as RunEvent])
    const r = render(<UsedBlock run={all} />)
    const rows = r.container.querySelectorAll('[data-testid="used"] li')
    expect(rows).toHaveLength(3)
    for (const li of rows) expect(li.querySelector('svg')).not.toBeNull()
  })
  it('R101 LEARN: a step a learned answer answered gets one plain line, once per record, with the site; none without one', () => {
    const l = { id: 'lrn_1', site: 'shop.test', learnedAt: 5 }
    const run = finished([step(2, { kind: 'click', actionClass: 'submit_form', learned: l }), step(3, { kind: 'click', actionClass: 'submit_form', learned: l }), step(4, { kind: 'click', actionClass: 'click', learned: { ...l, id: 'lrn_2' } })])
    const rows = usedLines(run)
    expect(rows.map(r => r.key)).toEqual(['learned'])
    expect(rows[0]!.text).toBe('Not asked again: Send this form on shop.test and Use this button on shop.test (you allowed it before).')
    expect(usedLines(finished([step(2, { kind: 'click', actionClass: 'click' })])).some(r => r.key === 'learned')).toBe(false)
  })
  it('R101 LEARN3: what this run taught is said in the receipt (the fold is closed after the run) with Undo, once per record', () => {
    const note = (seq: number, id: string): RunEvent => ({ ...b(seq), type: 'notice', tpl: 'notice.learned', values: { id, site: 'form-fx.test' } } as unknown as RunEvent)
    const run = finished([note(2, 'lrn_9'), note(3, 'lrn_9')])
    const rows = usedLines(run)
    expect(rows.map(r => r.key)).toEqual(['learnedNow:lrn_9'])
    expect(rows[0]!.text).toBe('Acira will not ask this again on form-fx.test.')
    const r = render(<UsedBlock run={run} />)
    expect(r.container.querySelector('[data-testid="learned-undo"]')).not.toBeNull()
    expect(usedLines(finished([step(2, { kind: 'click', actionClass: 'click' })])).some(x => x.key.startsWith('learnedNow'))).toBe(false)
  })
})

// FIX14 (items 2, 4 of the real-app tester's E2E3 report), RULED 10 Dec 2026 by the team: the agent's blocked count never includes the page's own held requests.
// "N blocked: it went beyond what you asked" counts only steps the AGENT tried and the check refused; what a page did by itself is another fact, said only in the run's details and never in those words.
describe('FIX14: the safety line under an answer is true', () => {
  const finished = (extra: RunEvent[], blockedSteps = 0) => (resetRunsForTests(), load)([{ ...b(1), type: 'run.state', state: 'running' }, ...extra, { ...b(900), type: 'receipt', receipt: { ...receipt(0), blocked: blockedSteps } } as RunEvent, { ...b(901), type: 'run.state', state: 'done' }])
  const pageRequests = (n: number, from = 100): RunEvent[] => Array.from({ length: n }, (_, i) => decided(from + i, 'block', { source: 'page' }))
  const nineSteps = Array.from({ length: 9 }, (_, i) => step(10 + i, { kind: 'navigate', summary: `Step ${i}` }))
  const BEYOND = /beyond what you asked/
  const breakdown = (run: ReturnType<typeof finished>) => receiptBreakdown(run)

  it('0 refused steps, 183 requests the page made by itself (the BBC News + GitHub task): no "blocked", no accusation, the 183 only in the details', () => {
    const run = finished([...nineSteps, decided(40, 'allow', { source: 'agent' }), decided(41, 'allow', { source: 'agent' }), ...pageRequests(183)])
    const p = protectionsUsed(run)
    expect(p.blocked).toBe(0)
    expect(p.pageHeld).toBe(183)
    const lines = usedLines(run)
    expect(lines.map(l => l.text)).toEqual(['Safety check: 2 steps checked and cleared.'])
    expect(lines[0]!.text).not.toMatch(BEYOND)
    expect(lines[0]!.text).not.toMatch(/blocked/)
    const row = breakdown(run).find(r => r.label === 'Page requests held back')!
    expect(row.value).toBe('183')
    expect(row.detail).toEqual(['Pages made these requests to other sites by themselves. They were not steps of the task.'])
    expect(row.detail!.join(' ')).not.toMatch(BEYOND)
    // the "Blocked" row of the details is the agent's steps and is not there either
    expect(breakdown(run).some(r => r.label === 'Blocked')).toBe(false)
  })

  it('0 refused steps and nothing cleared, 183 page requests: zero is silent (no line at all), the details still say the 183 plainly', () => {
    const run = finished([...nineSteps, ...pageRequests(183)])
    expect(usedLines(run)).toEqual([])
    const { container } = render(<UsedBlock run={run} />)
    expect(container.querySelector('[data-testid="used"]')).toBeNull()
    expect(breakdown(run).find(r => r.label === 'Page requests held back')!.value).toBe('183')
  })

  it('0 refused, 0 page requests: neither the line nor the details row exists', () => {
    const run = finished(nineSteps)
    expect(usedLines(run)).toEqual([])
    expect(breakdown(run).some(r => r.label === 'Page requests held back')).toBe(false)
  })

  it('3 refused steps of the agent: the line counts exactly those 3 (with the warning), the page\'s 183 stay out of it', () => {
    const run = finished([decided(40, 'allow', { source: 'agent' }), ...[41, 42, 43].map(n => decided(n, 'block', { source: 'agent' })), ...pageRequests(183)])
    const p = protectionsUsed(run)
    expect(p.blocked).toBe(3)
    expect(p.pageHeld).toBe(183)
    expect(usedLines(run).map(l => l.text)).toEqual(['Safety check: 1 step checked and cleared and 3 blocked: it went beyond what you asked.'])
    expect(breakdown(run).find(r => r.label === 'Page requests held back')!.value).toBe('183')
  })

  it('an old run (records without `source`): the old number is unknown for the agent line, so no false sentence; the cleared count and Careful are still said', () => {
    const run = finished([decided(2, 'allow'), decided(3, 'allow'), ...Array.from({ length: 9 }, (_, i) => decided(10 + i, 'block'))])
    const p = protectionsUsed(run)
    expect(p.blocked).toBe(0)
    expect(p.blockedUnknown).toBe(9)
    expect(p.pageHeld).toBe(0)
    expect(usedLines(run).map(l => l.text)).toEqual(['Safety check: 2 steps checked and cleared.'])
    // only old blocks and nothing else: silent
    expect(usedLines(finished(Array.from({ length: 4 }, (_, i) => decided(10 + i, 'block')))).some(l => l.key === 'check')).toBe(false)
    expect(breakdown(run).some(r => r.label === 'Page requests held back')).toBe(false)
    // an old run still renders under the answer
    expect(render(<UsedBlock run={run} />).container.querySelector('[data-testid="used"]')).not.toBeNull()
  })

  // R6-03: an old run cannot say whose request each block event was, but its receipt counts BLOCKED STEPS (the agent's own refused steps): that number, never the event count, never nothing when it is above zero
  it('R6-03: an old run (no `source`) shows the receipt\'s blocked STEPS, not the 9 events; nothing when the receipt says 0', () => {
    const events = [decided(2, 'allow'), decided(3, 'allow'), ...Array.from({ length: 9 }, (_, i) => decided(10 + i, 'block'))]
    const two = finished(events, 2)
    expect(protectionsUsed(two).blocked).toBe(2)
    expect(usedLines(two).map(l => l.text)).toEqual(['Safety check: 2 steps checked and cleared and 2 blocked: it went beyond what you asked.'])
    expect(usedLines(finished(events, 0)).map(l => l.text)).toEqual(['Safety check: 2 steps checked and cleared.'])
    // only old blocks + one refused step: the line is the refused step alone, never "9 blocked"
    const only = finished(Array.from({ length: 9 }, (_, i) => decided(10 + i, 'block')), 1)
    expect(usedLines(only).map(l => l.text)).toEqual(['Safety check: 1 blocked: it went beyond what you asked.'])
    expect(usedLines(only)[0]!.text).not.toMatch(/9/)
  })

  it('R6-03: a run with `source` on every record never reads the receipt\'s number into the line (the agent\'s own events are the count)', () => {
    const run = finished([decided(2, 'allow', { source: 'agent' }), ...pageRequests(5)], 4)
    expect(protectionsUsed(run).blocked).toBe(0)
    expect(usedLines(run).map(l => l.text)).toEqual(['Safety check: 1 step checked and cleared.'])
  })

  // RULED 10 Dec 2026 by the team: three values. Only a STEP the agent tried and that was refused ('agent') feeds "N blocked: it went beyond what you asked". A request to another site held inside an agent
  // action's window ('effect': a click that opens a news article starts dozens of ad requests; a click handler that posts to a second site) is its own quiet row of the details: never that line, never "the page's own doing".
  const effectRequests = (n: number, from = 300): RunEvent[] => Array.from({ length: n }, (_, i) => decided(from + i, 'block', { source: 'effect' }))
  const EFFECT = 'Requests to other sites held during or just after Acira’s steps'
  const effectRow = (run: ReturnType<typeof finished>) => breakdown(run).find(r => r.label === EFFECT)
  const sentence = (n: number) => `Safety check: ${n} blocked: it went beyond what you asked.`

  it('a click on a heavy page, then 40 ad requests held inside its window: the line shows 0 blocked (no line at all), the details show 40 under the "effect" row, never the page\'s row', () => {
    const run = finished([...nineSteps, decided(40, 'allow', { source: 'agent' }), ...effectRequests(40)])
    expect(protectionsUsed(run)).toMatchObject({ blocked: 0, effectHeld: 40, pageHeld: 0 })
    expect(usedLines(run).map(l => l.text)).toEqual(['Safety check: 1 step checked and cleared.'])
    expect(usedLines(run).map(l => l.text).join(' ')).not.toMatch(BEYOND)
    const row = effectRow(run)!
    expect(row.value).toBe('40')
    expect(row.label).not.toMatch(/by themselves|by itself|went beyond/i)
    expect(breakdown(run).some(r => r.label === 'Page requests held back')).toBe(false)
    expect(breakdown(run).some(r => r.label === 'Blocked')).toBe(false)
    // nothing else cleared: zero is silent, no line at all
    const bare = finished(effectRequests(40))
    expect(usedLines(bare)).toEqual([])
    expect(render(<UsedBlock run={bare} />).container.querySelector('[data-testid="used"]')).toBeNull()
    expect(effectRow(bare)!.value).toBe('40')
  })

  it('a refused step the agent itself tried: the line shows 1 (with the warning); the effect and page rows are not there', () => {
    const run = finished([decided(2, 'block', { source: 'agent' })])
    expect(protectionsUsed(run)).toMatchObject({ blocked: 1, effectHeld: 0, pageHeld: 0 })
    expect(usedLines(run).map(l => l.text)).toEqual([sentence(1)])
    expect(effectRow(run)).toBeUndefined()
    expect(breakdown(run).some(r => r.label === 'Page requests held back')).toBe(false)
  })

  it('idle page beacons (no agent action open): the "page" row, not the effect row, not the line', () => {
    const run = finished(pageRequests(25))
    expect(protectionsUsed(run)).toMatchObject({ blocked: 0, effectHeld: 0, pageHeld: 25 })
    expect(usedLines(run)).toEqual([])
    expect(breakdown(run).find(r => r.label === 'Page requests held back')!.value).toBe('25')
    expect(effectRow(run)).toBeUndefined()
  })

  it('a click handler posting to a second site and refused: the "effect" row; not the page\'s row, not the scare line', () => {
    const run = finished([decided(2, 'allow', { source: 'agent' }), decided(3, 'block', { source: 'effect' })])
    expect(protectionsUsed(run)).toMatchObject({ blocked: 0, effectHeld: 1, pageHeld: 0 })
    expect(usedLines(run).map(l => l.text)).toEqual(['Safety check: 1 step checked and cleared.'])
    expect(usedLines(run).map(l => l.text).join(' ')).not.toMatch(BEYOND)
    expect(effectRow(run)!.value).toBe('1')
    expect(breakdown(run).some(r => r.label === 'Page requests held back')).toBe(false)
  })

  it('all three together: 2 refused agent steps, 40 held inside action windows, 183 idle beacons: the line says 2, each row its own number', () => {
    const run = finished([decided(2, 'allow', { source: 'agent' }), decided(3, 'block', { source: 'agent' }), decided(4, 'block', { source: 'agent' }), ...effectRequests(40), ...pageRequests(183)], 2)
    expect(protectionsUsed(run)).toMatchObject({ blocked: 2, effectHeld: 40, pageHeld: 183 })
    expect(usedLines(run).map(l => l.text)).toEqual(['Safety check: 1 step checked and cleared and 2 blocked: it went beyond what you asked.'])
    expect(effectRow(run)!.value).toBe('40')
    expect(breakdown(run).find(r => r.label === 'Page requests held back')!.value).toBe('183')
  })

  it('an old run (no `source`) beside new effect records: the receipt\'s steps number stays the line (R6-03 unchanged); the effect row is its own', () => {
    const run = finished([decided(2, 'allow'), decided(3, 'block'), ...effectRequests(4)], 1)
    expect(usedLines(run).map(l => l.text)).toEqual(['Safety check: 1 step checked and cleared and 1 blocked: it went beyond what you asked.'])
    expect(effectRow(run)!.value).toBe('4')
  })

  it('the person\'s own "no" and a Stop are not "the safety check refused it"', () => {
    const run = finished([decided(2, 'block', { source: 'agent', decidedBy: 'user' }), decided(3, 'block', { source: 'agent', decidedBy: 'stop' })])
    expect(protectionsUsed(run).blocked).toBe(0)
    expect(usedLines(run).some(l => l.key === 'check')).toBe(false)
  })

  it('after an away period (the server was away, the page\'s own requests were held, the agent\'s steps were all allowed): no false sentence about the agent', () => {
    const away = { ...b(5), type: 'notice', level: 'warn', tpl: 'guard.away' } as unknown as RunEvent
    const back = { ...b(95), type: 'notice', level: 'info', tpl: 'guard.back' } as unknown as RunEvent
    const run = finished([away, ...pageRequests(9, 20), back])
    expect(usedLines(run)).toEqual([])
    expect(protectionsUsed(run).pageHeld).toBe(9)
    expect(breakdown(run).find(r => r.label === 'Page requests held back')!.value).toBe('9')
  })

  it('an ask about a page request is neither a refused step nor a held-back request (only blocks are counted)', () => {
    const ask = (n: number): RunEvent => ({ ...decided(n, 'block', { source: 'page' }), summary: { ...(decided(n, 'block', { source: 'page' }) as { summary: object }).summary, decision: { outcome: 'ask_user', ruleIds: ['C1'], tpl: 't', caseId: `c${n}` } } } as unknown as RunEvent)
    const p = protectionsUsed(finished([ask(2), ask(3)]))
    expect(p.blocked).toBe(0)
    expect(p.pageHeld).toBe(0)
  })
})

// SPDX-License-Identifier: AGPL-3.0-only
// FIX9 (item 1, E2E1 OURS-2, RULED 10 Dec 2026 by the team): a rule id on the wire is an OPAQUE token. The wire schema (guard/record-schemas.ts RULE_ID: letters, digits, `_ . : -`, at most 64) stays exactly
// as strict as it is; every id the device makes passes it, whatever the site (long hosts, ports, IPv6, internationalized names) and whatever the run id. The card used to put the site in the id
// (`<card>:read:<origin>`, `:asked:<kind>:<origin>`, `:noask:`, `:edit:`; `limit:<run>:<kind>:<origin>`): the server refused the whole step record. This file is a PROPERTY test over generated sites
// of EVERY producer of a rule id (the card in every shape, the card's edits and the AI's rows, the task limits, the rules service, the rules port, the learned answers) and over the record itself.
import { describe, expect, it } from 'vitest'
import type { ActionFacts, PermissionCard, ProfileRef, Rule } from '../../src/contracts'
import { createPolicyEngine } from '../../src/policy'
import { requestedClearance, taskIntent } from '../../src/policy/intent'
import { taskPlanOf } from '../../src/policy/task-kind'
import { createRulesPort } from '../../src/policy/rules-port'
import { isLimitRule, limitRuleOf } from '../../src/policy/task-limits'
import { cardRuleId, MAX_WIRE_RULE_ID, resetUnsafeRuleIdCount, siteTag, unsafeRuleIdCount, WIRE_RULE_ID, wireRuleId } from '../../src/policy/rule-ids'
import { parseRecord, RULE_ID_RE } from '../../src/guard/record-schemas'
import { learnedIdOf } from '../../src/runtime/learned-store'
import { noteRefusedRecord, refusedRecordTally, resetRefusedRecordTally } from '../../src/guard/refusal-log'
import { RemoteDecisionClient } from '../../src/guard/remote-decision-client'
import { LocalDecisionClient } from '../../src/guard'
import { createGuardLink } from '../../src/guard/net/link'
import type { GuardConnection, GuardResult } from '../../src/guard/net/connection'

const A: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }

// ---- generators (seeded: the same sites every run) ---------------------------------------------------------------------------------------------------------------------------------------
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const pick = <T,>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T
const int = (r: () => number, lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1))
const ALNUM = 'abcdefghijklmnopqrstuvwxyz0123456789'
const label = (r: () => number, n: number): string => Array.from({ length: n }, (_, i) => (i > 0 && i < n - 1 && r() < 0.1 ? '-' : pick(r, [...ALNUM]))).join('')
const IDN = ['münchen.example', 'пример.рф', '例え.jp', 'xn--mnchen-3ya.example', 'bücher.ch', 'βιβλίο.gr', 'مثال.إختبار']

/** a site the way a person or a model could name it: every shape of host the card might meet */
function genSite(r: () => number): string {
  const kind = pick(r, ['short', 'long', 'deep', 'ipv4', 'ipv6', 'idn', 'upper', 'plain'] as const)
  let host: string
  if (kind === 'short') host = `${label(r, int(r, 1, 8))}.example`
  else if (kind === 'long') host = [label(r, 61), label(r, 61), label(r, 61), label(r, 55), 'example'].join('.') // 253 characters
  else if (kind === 'deep') host = `${Array.from({ length: 8 }, () => label(r, int(r, 2, 9))).join('.')}.example`
  else if (kind === 'ipv4') host = `${int(r, 1, 255)}.${int(r, 0, 255)}.${int(r, 0, 255)}.${int(r, 1, 254)}`
  else if (kind === 'ipv6') host = `[2001:db8::${int(r, 1, 0xffff).toString(16)}:${int(r, 1, 0xffff).toString(16)}]`
  else if (kind === 'idn') host = pick(r, IDN)
  else if (kind === 'upper') host = `${label(r, 6).toUpperCase()}.EXAMPLE.COM`
  else host = 'shop.example'
  const scheme = pick(r, ['https', 'http'] as const)
  const port = r() < 0.4 ? `:${pick(r, [80, 443, 8080, 8443, int(r, 1, 65535)])}` : ''
  const www = r() < 0.15 && kind !== 'ipv4' && kind !== 'ipv6' ? 'www.' : ''
  const wild = r() < 0.1 && kind !== 'ipv4' && kind !== 'ipv6' ? '*.' : ''
  return `${scheme}://${wild}${www}${host}${port}`
}
const RUN_IDS = ['run_0123456789abcdef', `run_${'0123456789abcdef0123456789abcdef01234567'}`, 'run_550e8400-e29b-41d4-a716-446655440000', 'run with spaces/and slash', `run_${'x'.repeat(200)}`, 'run1', 'r']

const SENTENCES = [
  (s: string) => `Send a message on ${s} saying hello`,
  (s: string) => `Add the blue mug to my cart on ${s} without asking me`,
  (s: string) => `Download the invoice from ${s}`,
  (s: string) => `Subscribe me to the newsletter on ${s}`,
  (s: string) => `Look at the deals on ${s}`,
  (s: string) => `Fill the contact form on ${s} and submit it`,
]

function idsOf(card: PermissionCard): string[] {
  return [...card.rows.map((r) => r.rule.id), ...(card.groups ?? []).flatMap((g) => g.ruleIds ?? [])]
}
function bad(ids: readonly string[]): string[] {
  return ids.filter((id) => !RULE_ID_RE.test(id) || id.length > MAX_WIRE_RULE_ID || /[/\\]|:\/\//.test(id))
}

describe('FIX9: the wire rule id (policy/rule-ids.ts) and the schema agree', () => {
  it('WIRE_RULE_ID is the schema\'s RULE_ID: the same on boundary strings', () => {
    const samples = ['', 'a', 'a'.repeat(64), 'a'.repeat(65), 'card_run_x:read:https://host:8443', 'a/b', 'a b', 'ä', 'a:b.c-d_e', ':', '-', 'x'.repeat(63) + '/']
    for (const s of samples) expect(WIRE_RULE_ID.test(s), JSON.stringify(s)).toBe(RULE_ID_RE.test(s))
    expect(MAX_WIRE_RULE_ID).toBe(64)
  })
  it('the schema itself still refuses a site in an id and an id over 64 (the schema stays as strict as it is)', () => {
    const policy = createPolicyEngine()
    const facts: ActionFacts = { tool: 'act', kind: 'read', effect: 'read', tabId: 't1', profileId: 'p1', url: 'https://shop.example/', origin: 'https://shop.example' }
    const { record } = (policy as unknown as { stepCollect(i: unknown): { record: { rules: Array<Record<string, unknown>> } } }).stepCollect({ facts, runId: 'run1', homeProfileId: 'p1', posture: 'ask_first', scopeOrigins: ['https://shop.example'], userMessages: [], grants: { check: () => ({ ok: true, grantId: 'g' }), flowAllowed: () => true, revoke: () => undefined }, now: 1000 })
    expect(parseRecord('step', record).ok).toBe(true)
    for (const id of ['card_run_0123456789abcdef_1:read:https://lab-fx.test:53274', `card_run_0123456789abcdef_1:asked:send_message:${'a'.repeat(30)}`, '']) {
      const p = parseRecord('step', { ...record, rules: [{ ...record.rules[0], id }, ...record.rules.slice(1)] })
      expect(p.ok, id).toBe(false)
      expect(p.ok ? '' : p.path).toBe('rules.0.id')
    }
  })
  it('siteTag: opaque, short, stable, distinct per site; "all" for no site', () => {
    expect(siteTag(undefined)).toBe('all')
    expect(siteTag('')).toBe('all')
    const r = rng(11)
    const seen = new Map<string, string>()
    for (let i = 0; i < 2000; i++) {
      const s = genSite(r)
      const t = siteTag(s)
      expect(t).toMatch(/^s[0-9a-f]{12}$/)
      expect(t).toBe(siteTag(s))
      if (seen.has(t)) expect(seen.get(t)).toBe(s) // a tag collides only for the very same site
      seen.set(t, s)
      expect(t.toLowerCase()).not.toContain('://')
    }
  })
  it('cardRuleId: the prefix is shortened to a digest when the pair would not fit, the tail (kind, class, site tag) is kept whole; hostile prefixes never make an unsafe id', () => {
    for (const prefix of RUN_IDS.map((x) => `card_${x}_1`).concat(['', 'x'.repeat(500), 'a/b c', 'ä'.repeat(40)])) {
      for (const tail of [':asked:send_message:s0123456789ab', ':noask:credential_entry:all', ':plan:risk:account_change', ':edit:file_download:s0123456789ab', ':add:12:34', ':read:s0123456789ab', ':ai:3:private_network']) {
        const id = cardRuleId(prefix, tail)
        expect(WIRE_RULE_ID.test(id), `${prefix.slice(0, 30)} + ${tail} -> ${id}`).toBe(true)
        expect(id.endsWith(tail), id).toBe(true)
      }
    }
    expect(cardRuleId('card_run_1', ':read:s0123456789ab')).toBe('card_run_1:read:s0123456789ab') // a pair that fits is kept as it is
    expect(cardRuleId('x'.repeat(100), ':read:s0123456789ab', 'limit:').startsWith('limit:')).toBe(true) // a fixed head survives the shortening
  })
  it('wireRuleId: a safe id goes as it is; an unsafe one (older version, hand-made) goes as a digest and is counted, never as a refused record', () => {
    resetUnsafeRuleIdCount()
    expect(wireRuleId('rule_0123456789abcdef')).toBe('rule_0123456789abcdef')
    expect(unsafeRuleIdCount()).toBe(0)
    const w = wireRuleId('card_run_1:read:https://lab-fx.test:53274')
    expect(w).toMatch(/^w_[0-9a-f]{32}$/)
    expect(RULE_ID_RE.test(w)).toBe(true)
    expect(unsafeRuleIdCount()).toBe(1)
  })
})

describe('FIX9: every card shape, over generated sites and run ids, produces wire-safe ids', () => {
  const SITES = (() => { const r = rng(9001); return Array.from({ length: 160 }, () => genSite(r)) })()

  it('engine cards (the person\'s words name the site: "You asked" rows, the plan rows, "without asking me"), their edits and the AI\'s rows', () => {
    const r = rng(77)
    let rows = 0
    let siteRows = 0
    for (const [i, site] of SITES.entries()) {
      const runId = pick(r, RUN_IDS)
      const policy = createPolicyEngine()
      const message = pick(r, SENTENCES)(site)
      const intent = taskIntent(message)
      const requested = requestedClearance(message, intent) ?? { classes: ['send_message'], sites: [site], pairs: [{ site, classes: ['send_message', 'submit_form'] as never }] }
      const plan = taskPlanOf(message, intent) ?? taskPlanOf(`Send a message on https://shop.example saying hello`, taskIntent('Send a message on https://shop.example saying hello'))
      const card = policy.buildCardX({
        runId, userMessage: message, proposals: [], sites: [site, ...(i % 7 === 0 ? [pick(r, SITES)] : [])], profiles: [A], homeProfileId: 'p1', raisedBy: 'engine', engineClasses: ['send_message', 'submit_form'] as never,
        requested: requested as never, ...(plan ? { plan } : {}),
      })
      expect(bad(idsOf(card)), `${site} ${runId}`).toEqual([])
      rows += card.rows.length
      siteRows += card.rows.filter((x) => /:(asked|read|noask):/.test(x.rule.id)).length
      // the person edits a row and adds one: the edit / add ids
      const editable = card.rows.find((x) => x.rule.layer === 'default' && !x.rule.locked && x.rule.decision !== 'block') ?? card.rows.find((x) => x.rule.layer === 'task')
      const edited = policy.editCard(card.cardId, editable ? [{ ruleId: editable.rule.id, decision: editable.rule.decision === 'allow' ? 'ask' : 'block' }] : [], [{ scope: 'website', origin: site, actionClass: 'file_download', decision: 'block', reason: 'user_asked' }])
      expect(bad(idsOf(edited)), `edit ${site}`).toEqual([])
      // the AI's check merges rows into the open card
      const ai = policy.addAiRows(runId, [{ scope: 'website', origin: site, actionClass: 'private_network', decision: 'block', reason: 'ai_suggested' }, { scope: 'general', actionClass: 'delete', decision: 'block' }])
      if (ai) expect(bad(idsOf(ai)), `ai ${site}`).toEqual([])
      const applied = policy.applyCard((ai ?? edited).cardId)
      expect(bad(applied.taskRules.map((x) => x.id)), `applied ${site}`).toEqual([])
      // the site is the rule's OWN origin, never part of its id
      for (const t of applied.taskRules) expect(t.id.includes('://') || (t.origin ? t.id.includes(t.origin) : false), t.id).toBe(false)
    }
    expect(rows).toBeGreaterThan(500)
    expect(siteRows).toBeGreaterThan(100) // the site-bearing families were really produced
  })

  it('model cards (the model proposes rows for the sites the words name: "Read and browse pages" rows, `<card>:<n>` rows) and saved-rule cards', () => {
    const r = rng(78)
    let read = 0
    for (const site of SITES) {
      const runId = pick(r, RUN_IDS)
      const policy = createPolicyEngine()
      const card = policy.buildCardX({
        runId, userMessage: pick(r, SENTENCES)(site), sites: [site], profiles: [A], homeProfileId: 'p1', raisedBy: 'model',
        proposals: [
          { scope: 'website', origin: site, actionClass: 'file_download', decision: 'block', reason: 'ai_suggested' },
          { scope: 'website', origin: site, actionClass: 'send_message', decision: 'allow', reason: 'user_asked' },
          { scope: 'general', actionClass: 'purchase', decision: 'block' },
        ],
      })
      expect(bad(idsOf(card)), `${site} ${runId}`).toEqual([])
      read += card.rows.filter((x) => /:read:/.test(x.rule.id)).length
      const saved = policy.buildCardX({ runId: `${runId}-s`, userMessage: `Never download files on ${site}`, sites: [site], profiles: [A], homeProfileId: 'p1', target: 'saved', trusted: true, proposals: [{ scope: 'website', origin: site, actionClass: 'file_download', decision: 'block', reason: 'user_asked' }] })
      expect(bad(idsOf(saved)), `saved ${site}`).toEqual([])
    }
    expect(read).toBeGreaterThan(50)
  })

  it('the task limits ("never buy anything on <site>"): the id is opaque, still recognised as a limit, whatever the run id', () => {
    const r = rng(79)
    for (const site of SITES) {
      for (const runId of RUN_IDS) {
        const rule = limitRuleOf({ scope: 'website', origin: site, actionClass: pick(r, ['purchase', 'file_download', 'credential_entry', 'send_message'] as const), decision: 'block' } as never, runId, 1)
        expect(WIRE_RULE_ID.test(rule.id), `${runId.slice(0, 30)} ${rule.id}`).toBe(true)
        expect(isLimitRule(rule)).toBe(true)
        expect(rule.origin).toBe(site) // the site stays on the rule
      }
    }
    expect(limitRuleOf({ scope: 'general', actionClass: 'purchase', decision: 'block' } as never, 'run1', 1).id).toBe('limit:run1:purchase:all')
  })

  it('the rules service (the person\'s own saved rules): its own ids, and an id a caller makes up (hostile, foreign, too long) is never kept for a NEW rule; an existing rule keeps its id', () => {
    const policy = createPolicyEngine()
    for (const site of SITES.slice(0, 60)) {
      let saved: Rule | undefined
      try {
        saved = policy.rules.save({ scope: 'website', origin: site, actionClass: 'file_download', decision: 'block' }, 'user').rule
      } catch {
        continue // a site the rules page refuses
      }
      expect(WIRE_RULE_ID.test(saved.id), saved.id).toBe(true)
      expect(saved.id).toMatch(/^rule_[0-9a-f]{16}$/)
    }
    for (const hostile of ['card_run_1:read:https://lab-fx.test:53274', 'a/b', 'x'.repeat(70), 'ä', 'has space', '']) {
      const made = policy.rules.save({ id: hostile, scope: 'website', origin: 'https://shop.example', actionClass: 'file_download', decision: 'ask' }, 'user').rule
      expect(WIRE_RULE_ID.test(made.id), `${hostile} -> ${made.id}`).toBe(true)
      expect(made.id).not.toBe(hostile)
    }
    const fine = policy.rules.save({ id: 'rule_mine.1', scope: 'website', origin: 'https://shop.example', actionClass: 'submit_form', decision: 'ask' }, 'user').rule
    expect(fine.id).toBe('rule_mine.1') // a caller's id the wire takes is kept (an edit of a rule keeps its id)
    const again = policy.rules.save({ id: fine.id, scope: 'website', origin: 'https://shop.example', actionClass: 'submit_form', decision: 'block' }, 'user').rule
    expect(again.id).toBe(fine.id)
    expect(again.revision).toBe(2)
  })

  it('the rules port (task rules seeded for a skill or a schedule): `task_<run>_<n>`', () => {
    const policy = createPolicyEngine()
    const port = createRulesPort(policy)
    for (const runId of RUN_IDS) {
      for (const site of SITES.slice(0, 8)) {
        const rule = port.addTaskRule(runId, { layer: 'task', scope: 'website', origin: site, actionClass: 'read', decision: 'allow', locked: false, source: 'user', runId } as never)
        expect(WIRE_RULE_ID.test(rule.id), rule.id).toBe(true)
      }
    }
  })

  it('learned answers: the id the step writes (`learned.lrn_<24 hex>`) is wire-safe whatever the site and the shape', () => {
    const r = rng(81)
    for (const site of SITES) {
      const id = `learned.${learnedIdOf({ profileId: pick(r, ['p1', 'profile with spaces', 'x'.repeat(100)]), scheme: pick(r, ['http', 'https'] as const), site, actionClass: 'submit_form', shape: { kind: 'form', key: site } as never })}`
      expect(WIRE_RULE_ID.test(id), id).toBe(true)
    }
  })
})

describe('FIX9: the record itself: a step record that carries the applied card rules passes the schema (the server accepts it whole)', () => {
  it('for generated sites, runs and every card shape: parseRecord("step") is ok', () => {
    const r = rng(123)
    let parsed = 0
    for (let i = 0; i < 60; i++) {
      const site = genSite(r)
      const runId = pick(r, RUN_IDS)
      const policy = createPolicyEngine()
      const message = pick(r, SENTENCES)(site)
      const intent = taskIntent(message)
      const plan = taskPlanOf(message, intent)
      const card = policy.buildCardX({
        runId, userMessage: message, sites: [site], profiles: [A], homeProfileId: 'p1', raisedBy: i % 2 === 0 ? 'engine' : 'model', engineClasses: ['send_message'] as never,
        requested: { classes: ['send_message'], sites: [site], pairs: [{ site, classes: ['send_message', 'submit_form'] }] } as never, ...(plan && i % 2 === 0 ? { plan } : {}),
        proposals: [{ scope: 'website', origin: site, actionClass: 'file_download', decision: 'block', reason: 'ai_suggested' }],
      })
      policy.applyCard(card.cardId)
      const url = `${site.replace(/\*\./, '')}/page`
      let origin: string | undefined
      try { origin = new URL(url).origin } catch { origin = undefined }
      if (!origin) continue
      const facts: ActionFacts = { tool: 'act', kind: 'click', effect: 'write', tabId: 't1', profileId: 'p1', url, origin, target: { ref: 'e1', role: 'button', name: 'Send', backendNodeId: 7, isCredentialField: false, isPaymentField: false } }
      const collected = (policy as unknown as { stepCollect(i: unknown, as?: unknown): { record: unknown } }).stepCollect({ facts, runId, homeProfileId: 'p1', posture: 'ask_first', scopeOrigins: [origin], userMessages: [message], grants: { check: () => ({ ok: true, grantId: 'g' }), flowAllowed: () => true, revoke: () => undefined }, now: 1000 })
      const ids = (collected.record as { rules: Array<{ id: string }> }).rules.map((x) => x.id)
      expect(bad(ids), `${site} ${runId}`).toEqual([])
      const p = parseRecord('step', collected.record)
      expect(p.ok, `${site} ${runId}: ${p.ok ? '' : p.path}`).toBe(true)
      parsed++
    }
    expect(parsed).toBeGreaterThan(40)
  })

  it('an id the device did not make and the wire would refuse (a stale one) still gives an ACCEPTED record: the id goes as a digest (and is counted)', () => {
    resetUnsafeRuleIdCount()
    const policy = createPolicyEngine()
    const stale: Rule = { id: 'card_run_1:read:https://lab-fx.test:53274', revision: 1, layer: 'task', scope: 'website', origin: 'https://lab-fx.test:53274', actionClass: 'read', decision: 'allow', locked: false, runId: 'run1', source: 'from_message', createdAt: 1 }
    policy.addTaskRule('run1', stale)
    const facts: ActionFacts = { tool: 'act', kind: 'read', effect: 'read', tabId: 't1', profileId: 'p1', url: 'https://lab-fx.test:53274/', origin: 'https://lab-fx.test:53274' }
    const { record } = (policy as unknown as { stepCollect(i: unknown): { record: unknown } }).stepCollect({ facts, runId: 'run1', homeProfileId: 'p1', posture: 'ask_first', scopeOrigins: ['https://lab-fx.test:53274'], userMessages: [], grants: { check: () => ({ ok: true, grantId: 'g' }), flowAllowed: () => true, revoke: () => undefined }, now: 1000 })
    expect(parseRecord('step', record).ok).toBe(true)
    expect(unsafeRuleIdCount()).toBeGreaterThan(0)
  })
})

describe('FIX9: a refusal as malformed is recorded distinctly (the record kind and the failing field class, no content)', () => {
  const badRecord = (policy = createPolicyEngine()): unknown => {
    policy.addTaskRule('run1', { id: 'a/b', revision: 1, layer: 'task', scope: 'website', origin: 'https://x.example', actionClass: 'read', decision: 'allow', locked: false, runId: 'run1', source: 'from_message', createdAt: 1 } as Rule)
    return null
  }
  void badRecord

  it('noteRefusedRecord: names the kind and the field class (list positions become *), counts it, logs once and every 100th, and says nothing of the content', () => {
    resetRefusedRecordTally()
    const lines: string[] = []
    const rec = { rules: [{ id: 'fine' }, { id: 'https://secret-site.example/path?x=1' }] }
    const f = noteRefusedRecord('step', rec, 'refused', (l) => lines.push(l))
    expect(f).toMatch(/^[a-zA-Z$*.]+$/)
    expect(f).not.toMatch(/[0-9]/) // no list position
    expect(refusedRecordTally().total).toBe(1)
    expect(Object.keys(refusedRecordTally().byRecord)[0]).toMatch(/^step:/)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('"step"')
    expect(lines.join('\n')).not.toContain('secret-site')
    for (let i = 0; i < 99; i++) noteRefusedRecord('step', rec, 'refused', (l) => lines.push(l))
    expect(refusedRecordTally().total).toBe(100)
    expect(lines).toHaveLength(2) // the first and the 100th
    resetRefusedRecordTally()
    expect(refusedRecordTally().total).toBe(0)
  })

  it('a record the server refuses but the device\'s own schema accepts is `(server only)`', () => {
    resetRefusedRecordTally()
    const policy = createPolicyEngine()
    const facts: ActionFacts = { tool: 'act', kind: 'read', effect: 'read', tabId: 't1', profileId: 'p1', url: 'https://shop.example/', origin: 'https://shop.example' }
    const { record } = (policy as unknown as { stepCollect(i: unknown): { record: unknown } }).stepCollect({ facts, runId: 'run1', homeProfileId: 'p1', posture: 'ask_first', scopeOrigins: ['https://shop.example'], userMessages: [], grants: { check: () => ({ ok: true, grantId: 'g' }), flowAllowed: () => true, revoke: () => undefined }, now: 1000 })
    expect(noteRefusedRecord('step', record, 'refused', () => undefined)).toBe('(server only)')
  })

  it('through the remote client: a `refused` reply to a step record is counted with the failing field class; the answer is still the strict failure (nothing loosened)', async () => {
    resetRefusedRecordTally()
    const policy = createPolicyEngine()
    const facts: ActionFacts = { tool: 'act', kind: 'read', effect: 'read', tabId: 't1', profileId: 'p1', url: 'https://shop.example/', origin: 'https://shop.example' }
    // a rule the wire schema refuses, put straight into the record (the way the card's old ids were)
    const { record } = (policy as unknown as { stepCollect(i: unknown): { record: { rules: Array<Record<string, unknown>> } } }).stepCollect({ facts, runId: 'run1', homeProfileId: 'p1', posture: 'ask_first', scopeOrigins: ['https://shop.example'], userMessages: [], grants: { check: () => ({ ok: true, grantId: 'g' }), flowAllowed: () => true, revoke: () => undefined }, now: 1000 })
    const broken = { ...record, rules: [...record.rules, { ...record.rules[0], id: 'card_run_x:read:https://lab-fx.test:53274' }] }
    const conn = { call: async (): Promise<GuardResult> => ({ ok: false, error: 'refused', seq: 2 }) } as unknown as GuardConnection
    const failures: string[] = []
    const client = new RemoteDecisionClient({ connectionFor: () => conn, link: createGuardLink(), fallback: new LocalDecisionClient(), onFailure: (_t, r) => void failures.push(r) })
    await expect(client.step(broken as never)).rejects.toThrow(/refused/)
    expect(failures).toEqual(['refused']) // the lifecycle still hears the same typed reason
    expect(refusedRecordTally().byRecord['step:rules.*.id']).toBe(1)
    // an ordinary failure (a deadline) is NOT counted as a malformed record
    const slow = new RemoteDecisionClient({ connectionFor: () => ({ call: async (): Promise<GuardResult> => ({ ok: false, error: 'deadline', seq: 2 }) }) as unknown as GuardConnection, link: createGuardLink(), fallback: new LocalDecisionClient() })
    await expect(slow.step(broken as never)).rejects.toThrow(/deadline/)
    expect(refusedRecordTally().total).toBe(1)
    resetRefusedRecordTally()
  })
})

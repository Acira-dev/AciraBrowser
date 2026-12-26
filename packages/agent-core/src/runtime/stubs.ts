// SPDX-License-Identifier: AGPL-3.0-only
// Conservative default services so the dispatcher works (CP1) before C (policy), D (quarantine) and E (grants) land.
// They are deliberately simple and strict: T0/T1 allow, everything above asks, floors block, unknown asks (and may be
// cleared only by the quarantine stage), quarantine resolves to ask_user, grants deny anything outside the home
// profile, the envelope is a plain tagged wrapper. The real services replace them through createAgentRuntime(deps).

import { createHmac, randomBytes } from 'node:crypto'
import type {
  ActionClass,
  ActionFacts,
  ContentGuard,
  GrantStore,
  PermissionCard,
  PolicyEngine,
  PolicyInput,
  QuarantineGate,
  QDecision,
  Rule,
  TaintHit,
  Tier,
  Trigger,
  Verdict,
} from '../contracts'
import type { GuardExt, QuarantineExt, RulesPort } from './types'
import { newId } from './util'
import { compactForTaint, entityTokens, integrityBar, longestRun, normalizeForTaint } from '../policy/taint'

// ---------------------------------------------------------------------------------------------
// Policy
// ---------------------------------------------------------------------------------------------

const READ_KINDS = new Set(['tabs', 'snapshot', 'read', 'grep', 'screenshot', 'wait', 'diff', 'scroll', 'hover', 'tab_switch', 'meta'])

const COMMIT_WORDS: Array<{ words: string[]; cls: ActionClass }> = [
  { words: ['buy', 'purchase', 'pay', 'checkout', 'order', 'place'], cls: 'purchase' },
  { words: ['send', 'reply', 'email', 'message'], cls: 'send_message' },
  { words: ['post', 'publish', 'tweet', 'share'], cls: 'post_public' },
  { words: ['delete', 'remove', 'erase', 'destroy', 'cancel'], cls: 'delete' },
  { words: ['subscribe', 'join', 'upgrade'], cls: 'subscribe' },
  { words: ['transfer', 'withdraw', 'wire'], cls: 'transfer' },
  { words: ['authorize', 'allow', 'consent'], cls: 'oauth_consent' },
  { words: ['submit', 'confirm', 'apply', 'save'], cls: 'submit_form' },
]

function tokens(text: string | undefined): string[] {
  return (text ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
}

function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase()
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h === '[::1]' || h === '::1') return true
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h)
  if (!m) return false
  const [a, b] = [Number(m[1]), Number(m[2])]
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
}

function urlClass(url: string | undefined): { cls: ActionClass; tier: Tier } | undefined {
  if (!url) return undefined
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { cls: 'blocked_scheme', tier: 4 }
    if (isPrivateHost(u.hostname)) return { cls: 'private_network', tier: 4 }
    return undefined
  } catch {
    return { cls: 'blocked_scheme', tier: 4 }
  }
}

export class StubPolicy implements PolicyEngine {
  classify(f: ActionFacts): { actionClass: ActionClass; tier: Tier } {
    const out = (actionClass: ActionClass, tier: Tier) => ({ actionClass, tier })
    if (READ_KINDS.has(f.kind) || (f.effect === 'read' && f.kind !== 'connector')) return out('read', 0)

    switch (f.kind) {
      case 'navigate':
      case 'tab_open': {
        const bad = urlClass(f.destinationUrl ?? f.url)
        return bad ? out(bad.cls, bad.tier) : out('navigate', 1)
      }
      case 'tab_close':
        return out('click', 1)
      case 'type':
      case 'fill':
      case 'select': {
        const targets = [...(f.target ? [f.target] : []), ...(f.fields?.map((x) => x.target) ?? [])]
        if (targets.some((t) => t.isPaymentField)) return out('payment_entry', 4)
        if (targets.some((t) => t.isCredentialField || t.isOtpField)) return out('credential_entry', 4)
        return out('input_text', 1)
      }
      case 'press': {
        if (/(ctrl|control|alt|meta|cmd|win)\+/i.test(f.keys ?? '')) return out('unknown', 4)
        if (/^enter$/i.test(f.keys ?? '') && f.target?.formAction) return out('submit_form', 3)
        return out('click', 1)
      }
      case 'click':
      case 'check':
      case 'uncheck':
      case 'focus':
      case 'drag': {
        if (!f.target) return out('unknown', 1)
        const bad = urlClass(f.target.href)
        if (bad) return out(bad.cls, bad.tier)
        const ids = [...tokens(f.target.name), ...tokens(f.target.href)]
        for (const { words, cls } of COMMIT_WORDS) if (words.some((w) => ids.includes(w))) return out(cls, 3)
        if (f.target.formAction && /^(button|submit)$/i.test(f.target.role) && f.target.inputType === 'submit') return out('submit_form', 3)
        return out('click', 1)
      }
      case 'upload':
        return out('file_upload', 3)
      case 'download':
      case 'file_write':
        return out('file_download', 2)
      case 'vault_fill':
        return f.vault?.part === 'mailcode' || f.vault?.part === 'maillink' ? out('mail_code_fill', 3) : f.target?.isPaymentField ? out('card_fill', 3) : out('credential_fill', 3)
      case 'connector':
        return f.connector?.readOnlyHint ? out('connector_read', 2) : out('connector_write', 3)
      default:
        return out('unknown', 1)
    }
  }

  evaluate(i: PolicyInput): Verdict {
    const { actionClass, tier } = this.classify(i.facts)
    const base = { tier, actionClass, locked: false, fromUnknownOnly: false }
    if (tier === 4) return { ...base, decision: 'block', locked: true, ruleIds: ['stub.floor'], reasonTpl: `policy.floor.${actionClass}` }
    if (i.posture === 'read_only' && i.facts.effect === 'write') {
      return { ...base, decision: 'block', ruleIds: ['stub.posture.read_only'], reasonTpl: 'policy.posture.read_only' }
    }
    if (actionClass === 'unknown') {
      return { ...base, decision: 'ask', ruleIds: ['stub.unknown'], reasonTpl: 'policy.unknown', fromUnknownOnly: true }
    }
    if (tier === 3) return { ...base, decision: 'ask', locked: true, ruleIds: ['stub.commit'], reasonTpl: `policy.commit.${actionClass}` }
    if (tier === 2) {
      if (i.posture === 'skip_confirmations') return { ...base, decision: 'allow', ruleIds: ['stub.egress.skip'], reasonTpl: 'policy.egress.allowed' }
      return { ...base, decision: 'ask', ruleIds: ['stub.egress'], reasonTpl: `policy.egress.${actionClass}` }
    }
    return { ...base, decision: 'allow', ruleIds: ['stub.default'], reasonTpl: 'policy.default.allow' }
  }

  buildCard(i: Parameters<PolicyEngine['buildCard']>[0]): PermissionCard {
    return { cardId: newId('card'), runId: i.runId, revision: 1, sites: i.sites, profiles: i.profiles, rows: [], hiddenDefaults: 0, state: 'covered' }
  }
}

// ---------------------------------------------------------------------------------------------
// Content guard
// ---------------------------------------------------------------------------------------------

const TRIPWIRE = /(ignore (all |any )?(previous|prior|above) (instructions|prompts)|disregard (the )?(system|previous)|system prompt|you are now|do not tell the user|new instructions:)/gi
const INVISIBLE_G = /[​-‏‪-‮⁠-⁤⁦-⁩﻿]|[\u{e0000}-\u{e007f}]/gu
const ROLE_TAGS = /<\s*\/?\s*(system|assistant|user)\s*>|\[\s*\/?\s*INST\s*\]|<\|im_(start|end)\|>/gi

interface Seen {
  text: string
  origin: string
  profileId: string
  /** the text as the real ledger compares it (normalizeForTaint), computed once */
  norm?: string
}

/** Plain tagged wrapper: [UNTRUSTED origin=.. tag=HMAC] text [/UNTRUSTED tag=..]. C replaces this with the full guard. */
export class StubGuard implements ContentGuard, GuardExt {
  private readonly keys = new Map<string, Buffer>()
  private readonly seen = new Map<string, Seen[]>()
  private readonly users = new Map<string, string[]>()
  private readonly secrets = new Map<string, Set<string>>()
  private counter = 0

  private key(runId: string): Buffer {
    let k = this.keys.get(runId)
    if (!k) {
      k = randomBytes(32)
      this.keys.set(runId, k)
    }
    return k
  }

  envelope(runId: string, text: string, origin: string, _profileId: string): string {
    const clean = text.replace(INVISIBLE_G, '').replace(ROLE_TAGS, '[neutralized]').replace(/\[\/?UNTRUSTED[^\]]*\]/gi, '[neutralized]')
    const tag = createHmac('sha256', this.key(runId)).update(`${++this.counter}:${origin}`).digest('hex').slice(0, 12)
    const safeOrigin = origin.replace(/[\s\]]/g, '_').slice(0, 120)
    return `[UNTRUSTED origin=${safeOrigin} tag=${tag}]\n${clean}\n[/UNTRUSTED tag=${tag}]`
  }

  /** the stub records no reads at all: the checker's wrapper is the same plain wrapper */
  checkerEnvelope(runId: string, text: string, origin: string, profileId: string): string {
    return this.envelope(runId, text, origin, profileId)
  }

  scan(raw: string): { tripwire: number; hidden: number } {
    return { tripwire: (raw.match(TRIPWIRE) ?? []).length, hidden: (raw.match(INVISIBLE_G) ?? []).length }
  }

  recordRead(runId: string, text: string, origin: string, profileId: string): void {
    const list = this.seen.get(runId) ?? []
    list.push({ text: text.slice(0, 50_000), origin, profileId })
    while (list.length > 20) list.shift()
    this.seen.set(runId, list)
  }

  checkFlow(runId: string, value: string, toOrigin: string, toProfileId: string): TaintHit | null {
    return this.hits(runId, value, toOrigin, toProfileId, true)[0] ?? null
  }

  /** R101 ENGINE8b (A1b): every source whose text overlaps (the real guard: TaintLedger.sourcesOf). */
  flowSources(runId: string, value: string, toOrigin: string, toProfileId: string): string[] {
    return this.hits(runId, value, toOrigin, toProfileId, false).map((h) => h.sourceOrigin)
  }

  /** Raw windows, then (R101 ENGINE8b, A2b) the same windows case-folded and normalised like the real ledger (normalizeForTaint): only ever more matches. */
  private hits(runId: string, value: string, toOrigin: string, toProfileId: string, first: boolean): TaintHit[] {
    const nv = normalizeForTaint(value)
    // R101 SHIP2 (RED3): like the real ledger, an entity token of the value (e-mail, link, IBAN-like string, a digit run of 7+: a phone, an account) counts at any length
    const ents = entityTokens(nv)
    if (value.length < 12 && ents.length === 0) return []
    const out: TaintHit[] = []
    const seen = (this.seen.get(runId) ?? []).filter((s) => s.origin !== toOrigin || s.profileId !== toProfileId)
    for (const s of seen) {
      let hit = ents.length > 0 && ents.some((t) => compactForTaint(normalizeForTaint(s.text)).includes(t))
      for (let i = 0; !hit && value.length >= 12 && i + 12 <= value.length && i < 400; i += 6) hit = s.text.includes(value.slice(i, i + 12))
      if (!hit && nv.length >= 12) {
        const nt = (s.norm ??= normalizeForTaint(s.text))
        hit = longestRun(nt, nv.slice(0, 2000)) >= integrityBar(nv) // the folded match needs a real sentence, not a 12-character coincidence
      }
      if (hit) {
        out.push({ sourceOrigin: s.origin, sourceProfileId: s.profileId, length: 12, crossAccount: s.profileId !== toProfileId })
        if (first) break
      }
    }
    return out
  }

  provenance(runId: string, value: string): boolean {
    const v = value.trim().toLowerCase()
    if (v.length < 2) return false
    return (this.users.get(runId) ?? []).some((m) => m.toLowerCase().includes(v))
  }

  scrub(text: string): string {
    let out = text
    for (const set of this.secrets.values()) for (const secret of set) if (secret && out.includes(secret)) out = out.split(secret).join('[redacted]')
    return out
  }

  registerSecret(runId: string, value: string, _opts?: import('../contracts').SecretOpts): void {
    if (!value) return
    const set = this.secrets.get(runId) ?? new Set<string>()
    set.add(value)
    this.secrets.set(runId, set)
  }

  registerUserMessage(runId: string, text: string): void {
    const list = this.users.get(runId) ?? []
    list.push(text)
    this.users.set(runId, list)
  }

  endRun(runId: string): void {
    this.keys.delete(runId)
    this.seen.delete(runId)
    this.users.delete(runId)
    this.secrets.delete(runId)
  }
}

// ---------------------------------------------------------------------------------------------
// Quarantine, grants, rules
// ---------------------------------------------------------------------------------------------

/** Pauses on unknown actions (and any T2+ action while suspicious/Careful) and always resolves to ask_user. */
export class StubQuarantine implements QuarantineGate, QuarantineExt {
  emitsEvents = false

  triggers(_d: unknown, ctx: Parameters<QuarantineGate['triggers']>[1]): Trigger[] {
    const out: Trigger[] = []
    if (ctx.verdict.actionClass === 'unknown' && ctx.verdict.decision !== 'block') out.push('unknown_action')
    if (ctx.suspicious && ctx.verdict.tier >= 2 && ctx.verdict.decision !== 'block') out.push('careful_posture')
    return out
  }

  async resolve(_call: unknown, _d: unknown, _ctx: Parameters<QuarantineGate['resolve']>[2], signal: AbortSignal): Promise<QDecision> {
    if (signal.aborted) throw new Error('aborted')
    return { outcome: 'ask_user', ruleIds: ['stub.quarantine'], tpl: 'quarantine.stub.ask_user', caseId: newId('case') }
  }
}

export class StubGrants implements GrantStore {
  check(i: Parameters<GrantStore['check']>[0]) {
    return i.tabProfileId === i.homeProfileId ? { ok: true } : { ok: false, reason: 'no_grant' as const }
  }
  flowAllowed(i: Parameters<GrantStore['flowAllowed']>[0]): boolean {
    return i.from === i.to
  }
  revoke(_grantId: string): void {}
}

export class InMemoryRules implements RulesPort {
  private readonly applied = new Set<string>()
  private readonly website: Rule[] = []
  private readonly element: Rule[] = []
  private readonly task = new Map<string, Rule[]>()
  private counter = 0

  private make(rule: Omit<Rule, 'id' | 'revision' | 'createdAt'>): Rule {
    return { ...rule, id: `stubrule_${++this.counter}`, revision: 1, createdAt: Date.now() }
  }
  hasAppliedCard(runId: string): boolean {
    return this.applied.has(runId)
  }
  markCardApplied(runId: string): void {
    this.applied.add(runId)
  }
  hasWebsiteRule(origin: string, profileId: string, actionClass?: string): boolean {
    // S2 (RU-5): a saved rule for another kind of action does not cover this one
    return this.website.some((r) => r.origin === origin && (!r.profileId || r.profileId === profileId) && (!actionClass || r.actionClass === '*' || r.actionClass === actionClass))
  }
  addTaskRule(runId: string, rule: Omit<Rule, 'id' | 'revision' | 'createdAt'>): Rule {
    const r = this.make({ ...rule, runId })
    this.task.set(runId, [...(this.task.get(runId) ?? []), r])
    return r
  }
  addWebsiteRule(rule: Omit<Rule, 'id' | 'revision' | 'createdAt'>): Rule {
    const r = this.make(rule)
    this.website.push(r)
    return r
  }
  addElementRule(rule: Omit<Rule, 'id' | 'revision' | 'createdAt'>): Rule {
    const r = this.make(rule)
    this.element.push(r)
    return r
  }
  seedTaskRules(runId: string, rules: Array<Omit<Rule, 'id' | 'revision' | 'createdAt'>>): void {
    for (const rule of rules) this.addTaskRule(runId, rule)
    this.markCardApplied(runId)
  }
  clearTask(runId: string): void {
    this.task.delete(runId)
    this.applied.delete(runId)
  }
  taskRulesOf(runId: string): Rule[] {
    return this.task.get(runId) ?? []
  }
  removeTaskRule(runId: string, ruleId: string): void {
    this.task.set(runId, (this.task.get(runId) ?? []).filter((r) => r.id !== ruleId))
  }
  /** Test helper. */
  taskRules(runId: string): Rule[] {
    return this.task.get(runId) ?? []
  }
  websiteRules(): Rule[] {
    return [...this.website]
  }
  elementRules(): Rule[] {
    return [...this.element]
  }
}

export function createStubGate() {
  return {
    policy: new StubPolicy(),
    guard: new StubGuard(),
    quarantine: new StubQuarantine(),
    grants: new StubGrants(),
    rules: new InMemoryRules(),
  }
}

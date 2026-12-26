// SPDX-License-Identifier: AGPL-3.0-only
// Saved rules (layer 'user') over F's Store repos `rules` and `rule_revisions`: list / save / delete / revert with
// revision history, undo tokens and a last-triggered stamp. Only trusted-panel IPC and approved cards reach this
// service (a tool can never write a rule), and it enforces the safety invariants again at the storage boundary:
//   * saved rules are layer 'user', never locked, never floor;
//   * a model proposal never becomes a rule silently: source is forced to 'user' for panel edits and 'from_approval'
//     for approval buttons; only an applied "Save to my rules" card may carry ai_suggested / from_message / skill;
//   * Allow cannot be saved over a locked row, except the two explicit exceptions (purchase with an amount cap,
//     one private-network origin) which must be website-scoped and user-authored.

import { CAP_CURRENCY_CODES } from './cap-vocab' // GUARD RULES2
import type { ActionClass, ElementMatcher, Repo, Rule, RuleScope, RuleSource } from '../contracts'
import { getDomain } from 'tldts'
import { defaultRowFor } from './defaults'
import { cleanAttrs, hasStableAttr } from './element-rules'
import { matchOriginPattern, subdomainPattern } from './urls'
import { WIRE_RULE_ID } from './rule-ids' // FIX9

export type RuleChangeBy = 'user' | 'approval' | 'card' | 'import' | 'system'
export type RuleChange = 'created' | 'updated' | 'deleted' | 'reverted'

export interface RuleRevision {
  id: string
  ruleId: string
  revision: number
  /** The rule as of this revision, or null for a deletion. */
  rule: Rule | null
  change: RuleChange
  by: RuleChangeBy
  at: number
}

export type StoredRule = Rule & { lastTriggeredAt?: number }

export type RuleErrorCode = 'locked_class' | 'bad_origin' | 'bad_scope' | 'bad_cap' | 'bad_element' | 'bad_layer' | 'not_found' | 'no_such_revision'

export class RuleError extends Error {
  constructor(
    public readonly code: RuleErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'RuleError'
  }
}

export interface RuleInput {
  id?: string
  scope: RuleScope
  origin?: string
  element?: ElementMatcher
  actionClass: ActionClass | '*'
  tool?: string
  /** G2 (SC-02): with `tool`, the schema hash the rule is bound to. */
  toolHash?: string
  decision: Rule['decision']
  profileId?: string
  source?: RuleSource
  amountCapMinor?: number
  /** GUARD RULES2: the currency of that limit (ISO code): required for a limit that allows paying */
  amountCurrency?: string
  note?: string
  /**
   * S2 (RU-3): website rules. 'exact' = this host (and www.), 'subdomains' = the registrable domain and every subdomain. Absent on a NEW
   * rule: Block / Ask default to 'subdomains' (a Block on shop.com covers checkout.shop.com), Allow to 'exact'. Absent on an update: the
   * stored origin is kept as it is (existing rules keep their exact semantics).
   */
  originScope?: 'exact' | 'subdomains'
  /** S2 (RU-3): website rules only: limit the rule to pages under this path ("/checkout"). */
  pathPrefix?: string
  /** S2: a read-only site (website scope only): stored as actionClass '*', decision 'ask', readOnly true. */
  readOnly?: boolean
  /** R101 W-RULES C: a site allow-list (General Block on '*' except these sites): see Rule.allowOnly. */
  allowOnly?: string[]
  /** VAULT2: when an Allow grant ends (ms); null removes the end; absent keeps what is stored. */
  expiresAt?: number | null
}

export interface RulesServiceDeps {
  rules: Repo<StoredRule>
  revisions: Repo<RuleRevision>
  now?: () => number
  newId?: () => string
}

export interface UndoToken {
  token: string
}

/** Normalize an origin the user typed: 'Shop.com' -> 'https://shop.com', '*.shop.com' -> 'https://*.shop.com'. */
export function normalizeRuleOrigin(raw: string): string | undefined {
  const t = raw.trim()
  if (!t) return undefined
  if (t.startsWith('mcp:')) return /^mcp:[A-Za-z0-9._-]{1,80}$/.test(t) ? t : undefined
  if (t === '*') return '*'
  const m = /^(?:(https?):\/\/)?(\*\.)?([^\s/:?#*]+|\[[0-9a-fA-F:.]+\])(?::(\d{1,5}))?(?:[/?#].*)?$/i.exec(t)
  if (!m) return undefined
  const scheme = (m[1] ?? 'https').toLowerCase()
  let host = m[3].toLowerCase()
  if (!/^(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])$/.test(host)) {
    // internationalized name: let the URL parser punycode it
    try {
      host = new URL(`https://${host}`).hostname
    } catch {
      return undefined
    }
  }
  if (!host || host.startsWith('.') || host.endsWith('.') || host.includes('..') || host.includes(' ')) return undefined
  // agent review P12 (17 Dec 2026): the scheme's default port is dropped ("shop.example:443" is https://shop.example): a page origin never carries it, so a kept one matched nothing
  const port = m[4] && !((scheme === 'https' && m[4] === '443') || (scheme === 'http' && m[4] === '80')) ? m[4] : undefined
  return `${scheme}://${m[2] ?? ''}${host}${port ? `:${port}` : ''}`
}

export const KNOWN_CLASSES: ReadonlySet<string> = new Set<string>([
  '*', 'read', 'navigate', 'nav_new_origin', 'nav_with_data', 'input_text', 'select', 'click', 'cart_add', 'submit_form', 'send_message', 'post_public',
  'purchase', 'subscribe', 'transfer', 'delete', 'account_change', 'oauth_consent', 'file_upload', 'file_download', 'credential_entry',
  'payment_entry', 'credential_fill', 'card_fill', 'mail_code_fill', 'account_switch', 'dialog_accept', 'tab_open', 'connector_read', 'connector_write',
  'private_network', 'blocked_scheme', 'legal_assent', 'unknown',
])

interface Normalized {
  scope: RuleScope
  origin?: string
  element?: ElementMatcher
  actionClass: ActionClass | '*'
  tool?: string
  toolHash?: string
  decision: Rule['decision']
  profileId?: string
  source: RuleSource
  amountCapMinor?: number
  amountCurrency?: string
  note?: string
  pathPrefix?: string
  readOnly?: boolean
  allowOnly?: string[]
  expiresAt?: number
  clearExpiry?: boolean
}

/** S2 (RU-3): "/checkout" -> "/checkout"; must start with "/", no wildcards, no query, <= 200 chars. */
export function normalizePathPrefix(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const t = raw.trim()
  if (!t) return undefined
  if (!t.startsWith('/') || /[*?#\s]/.test(t) || t.length > 200) throw new RuleError('bad_origin', 'A page path starts with / (for example /checkout) and has no * or ?.')
  const p = t.replace(/\/{2,}/g, '/').replace(/\/+$/, '')
  return p || undefined
}

export class RulesService {
  private readonly rules: Repo<StoredRule>
  private readonly revisions: Repo<RuleRevision>
  private readonly now: () => number
  private readonly newId: () => string
  private readonly undos = new Map<string, { snapshots: Array<{ id: string; before: StoredRule | undefined }>; expires: number }>()

  constructor(deps: RulesServiceDeps) {
    this.rules = deps.rules
    this.revisions = deps.revisions
    this.now = deps.now ?? (() => Date.now())
    this.newId = deps.newId ?? (() => `rule_${globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`)
  }

  /** All saved rules (layer 'user'), oldest first. */
  list(filter?: { scope?: RuleScope; profileId?: string; origin?: string }): StoredRule[] {
    let rows = this.rules.list().filter((r) => r.layer === 'user')
    if (filter?.scope) rows = rows.filter((r) => r.scope === filter.scope)
    if (filter?.profileId !== undefined) rows = rows.filter((r) => r.profileId === filter.profileId)
    if (filter?.origin) rows = rows.filter((r) => r.origin && matchOriginPattern(r.origin, filter.origin as string, false))
    return rows.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  }

  get(id: string): StoredRule | undefined {
    return this.rules.get(id)
  }

  /** Create or update a saved rule. `by` decides the stored source (a panel edit is always 'user'). */
  save(input: RuleInput, by: RuleChangeBy = 'user'): { rule: StoredRule; undo: UndoToken } {
    const existing = input.id ? this.rules.get(input.id) : undefined
    if (input.id && existing && existing.layer !== 'user') throw new RuleError('bad_layer', 'Only saved rules can be changed here.')
    const normalized = this.validate(input, by, !existing)
    const at = this.now()
    const id = input.id !== undefined && (existing !== undefined || WIRE_RULE_ID.test(input.id)) ? input.id : this.newId() // FIX9: a caller-made id the wire would refuse is never kept for a NEW rule (a rule id is an opaque token)
    const rule: StoredRule = {
      id,
      revision: (existing?.revision ?? 0) + 1,
      layer: 'user',
      scope: normalized.scope,
      ...(normalized.origin ? { origin: normalized.origin } : {}),
      ...(normalized.element ? { element: normalized.element } : {}),
      actionClass: normalized.actionClass,
      ...(normalized.tool ? { tool: normalized.tool } : {}),
      ...(normalized.tool && normalized.toolHash ? { toolHash: normalized.toolHash } : {}),
      decision: normalized.decision,
      locked: false,
      ...(normalized.profileId ? { profileId: normalized.profileId } : {}),
      source: normalized.source,
      ...(normalized.amountCapMinor !== undefined ? { amountCapMinor: normalized.amountCapMinor } : {}),
      ...(normalized.amountCapMinor !== undefined && normalized.amountCurrency ? { amountCurrency: normalized.amountCurrency } : {}),
      ...(normalized.pathPrefix ? { pathPrefix: normalized.pathPrefix } : {}),
      ...(normalized.readOnly ? { readOnly: true } : {}),
      ...(normalized.allowOnly ? { allowOnly: normalized.allowOnly } : {}),
      ...(!normalized.clearExpiry && (normalized.expiresAt ?? existing?.expiresAt) ? { expiresAt: (normalized.expiresAt ?? existing?.expiresAt) as number } : {}),
      createdAt: existing?.createdAt ?? at,
      ...(normalized.note ? { note: normalized.note.slice(0, 200) } : {}),
      ...(existing?.lastTriggeredAt ? { lastTriggeredAt: existing.lastTriggeredAt } : {}),
    }
    this.rules.put(rule)
    this.writeRevision(rule, existing ? 'updated' : 'created', by, at)
    return { rule, undo: this.rememberUndo([{ id, before: existing }]) }
  }

  delete(id: string, by: RuleChangeBy = 'user'): { undo: UndoToken } {
    const existing = this.rules.get(id)
    if (!existing) throw new RuleError('not_found', 'That rule no longer exists.')
    const at = this.now()
    this.rules.delete(id)
    this.revisions.put({ id: `${id}@${existing.revision + 1}`, ruleId: id, revision: existing.revision + 1, rule: null, change: 'deleted', by, at })
    return { undo: this.rememberUndo([{ id, before: existing }]) }
  }

  revisionsOf(ruleId: string): RuleRevision[] {
    return this.revisions.list({ ruleId }).sort((a, b) => b.revision - a.revision)
  }

  /** Restore the rule as it was at `toRevision` (creating a new revision). */
  revert(ruleId: string, toRevision: number, by: RuleChangeBy = 'user'): { rule: StoredRule; undo: UndoToken } {
    const target = this.revisions.get(`${ruleId}@${toRevision}`)
    if (!target || !target.rule) throw new RuleError('no_such_revision', 'That version of the rule is not available.')
    const existing = this.rules.get(ruleId)
    const at = this.now()
    const latest = Math.max(existing?.revision ?? 0, ...this.revisions.list({ ruleId }).map((r) => r.revision))
    const rule: StoredRule = { ...(target.rule as StoredRule), revision: latest + 1, ...(existing?.lastTriggeredAt ? { lastTriggeredAt: existing.lastTriggeredAt } : {}) }
    this.rules.put(rule)
    this.writeRevision(rule, 'reverted', by, at)
    return { rule, undo: this.rememberUndo([{ id: ruleId, before: existing }]) }
  }

  /** Undo the last save/delete/revert/reset identified by the token (the "Undo" toast). */
  undo(token: string): boolean {
    this.sweepUndos()
    const u = this.undos.get(token)
    if (!u) return false
    this.undos.delete(token)
    const at = this.now()
    for (const s of u.snapshots) {
      if (s.before) {
        const current = this.rules.get(s.id)
        const restored: StoredRule = { ...s.before, revision: (current?.revision ?? s.before.revision) + 1 }
        this.rules.put(restored)
        this.writeRevision(restored, 'reverted', 'user', at)
      } else {
        const current = this.rules.get(s.id)
        this.rules.delete(s.id)
        if (current) this.revisions.put({ id: `${s.id}@${current.revision + 1}`, ruleId: s.id, revision: current.revision + 1, rule: null, change: 'deleted', by: 'user', at })
      }
    }
    return true
  }

  /** "Reset to defaults": removes saved General rows (shipped defaults apply again). `all` also removes Website/Element rules. */
  resetToDefaults(opts: { all?: boolean } = {}): { removed: number; undo: UndoToken } {
    const victims = this.list().filter((r) => opts.all || r.scope === 'general')
    const snapshots = victims.map((r) => ({ id: r.id, before: r as StoredRule | undefined }))
    const at = this.now()
    for (const r of victims) {
      this.rules.delete(r.id)
      this.revisions.put({ id: `${r.id}@${r.revision + 1}`, ruleId: r.id, revision: r.revision + 1, rule: null, change: 'deleted', by: 'user', at })
    }
    return { removed: victims.length, undo: this.rememberUndo(snapshots) }
  }

  /** Last-triggered stamp for rules that decided an action (no new revision). */
  stampTriggered(ruleIds: readonly string[], at: number = this.now()): void {
    for (const id of ruleIds) {
      const r = this.rules.get(id)
      if (r && r.layer === 'user') this.rules.put({ ...r, lastTriggeredAt: at })
    }
  }

  // ---------------------------------------------------------------------------------------------------------
  private validate(input: RuleInput, by: RuleChangeBy, isNew = true): Normalized {
    // S2: a read-only site is a website-wide Ask for every change, applied after the lattice (policy/evaluator.ts); class and decision are fixed
    if (input.readOnly === true) {
      if (input.scope !== 'website') throw new RuleError('bad_scope', 'Read-only is set for a website.')
      input = { ...input, actionClass: '*', decision: 'ask', amountCapMinor: undefined, tool: undefined }
    }
    // R101 W-RULES C: a site allow-list is a General Block on every kind of action except on the listed web sites: shape fixed, sites normalized to https origins
    let allowOnly: string[] | undefined
    if (input.allowOnly !== undefined) {
      if (input.scope !== 'general' || input.decision !== 'block' || input.actionClass !== '*') throw new RuleError('bad_scope', 'A list of the only sites to use is a General Block on everything else.')
      const list = [...new Set(input.allowOnly.map((o) => (typeof o === 'string' ? normalizeRuleOrigin(o) : undefined)).filter((o): o is string => !!o && o !== '*' && !o.startsWith('mcp:')).map((o) => o.replace('://*.', '://')))]
      if (list.length === 0 || list.length > 12) throw new RuleError('bad_origin', 'Name one to twelve websites, such as wikipedia.org.')
      allowOnly = list
    }
    if (!KNOWN_CLASSES.has(input.actionClass)) throw new RuleError('bad_scope', 'Unknown kind of action.')
    if (!['allow', 'ask', 'block'].includes(input.decision)) throw new RuleError('bad_scope', 'Unknown decision.')
    let origin: string | undefined
    let element: ElementMatcher | undefined
    let pathPrefix: string | undefined
    if (input.scope === 'general') {
      if (input.origin || input.element) throw new RuleError('bad_scope', 'A General rule has no website.')
    } else if (input.scope === 'website') {
      origin = input.origin ? normalizeRuleOrigin(input.origin) : undefined
      if (!origin) throw new RuleError('bad_origin', 'Enter a website such as shop.example.')
      if (origin === '*' && input.decision === 'allow') throw new RuleError('bad_origin', 'Allow needs a specific website.')
      // S2 (RU-3): explicit scope, or the default for a new rule (Block / Ask cover the whole site incl. subdomains, Allow is exact)
      if (origin !== '*' && !origin.startsWith('mcp:')) {
        // a "*.site" the person typed is already their explicit choice of scope
        const typedWild = origin.includes('://*.')
        const scope = input.originScope ?? (isNew && !typedWild ? (input.decision === 'allow' ? 'exact' : 'subdomains') : undefined)
        if (scope === 'subdomains') origin = subdomainPattern(origin.replace('://*.', '://'))
        else if (scope === 'exact') origin = origin.replace('://*.', '://')
        // never a wildcard over a public suffix ("*.co.uk", "*.github.io"): it would cover unrelated sites
        const wild = /^https?:\/\/\*\.([^/:]+)/i.exec(origin)
        if (wild && !getDomain(wild[1], { allowPrivateDomains: true })) throw new RuleError('bad_origin', 'That is a whole domain ending (like .co.uk), not one website. Enter the site itself.')
      }
      pathPrefix = normalizePathPrefix(input.pathPrefix)
    } else if (input.scope === 'element') {
      const e = input.element
      const eo = e?.origin ? normalizeRuleOrigin(e.origin) : undefined
      if (!e || !eo || eo === '*') throw new RuleError('bad_element', 'An element rule needs a website and an element.')
      const attrs = cleanAttrs(e.attrs)
      if (!e.role && !e.namePattern && !e.urlPattern && !attrs) throw new RuleError('bad_element', 'Pick an element to describe.')
      // S2 (RU-2): an element with no name, no link and no stable attribute would match EVERY element of its role on the site
      if (isNew && !e.namePattern?.trim() && !e.urlPattern && !hasStableAttr(attrs)) {
        throw new RuleError('bad_element', 'This element has no label or stable attribute, so the rule would apply to every element of this kind on the site. Pick a labelled element (or the text next to it).')
      }
      element = { origin: eo, ...(e.role ? { role: e.role.slice(0, 40) } : {}), ...(e.namePattern ? { namePattern: e.namePattern.slice(0, 200) } : {}), ...(e.urlPattern ? { urlPattern: e.urlPattern.slice(0, 300) } : {}), ...(attrs ? { attrs } : {}) }
    } else {
      throw new RuleError('bad_scope', 'Unknown rule scope.')
    }

    let source: RuleSource
    if (by === 'user') source = 'user'
    else if (by === 'approval') source = 'from_approval'
    else if (by === 'card') source = input.source && input.source !== 'acira_default' ? input.source : 'user'
    else source = input.source && input.source !== 'acira_default' ? input.source : 'user'

    const cls = input.actionClass
    if (input.decision === 'allow' && cls !== '*') {
      const row = defaultRowFor(cls)
      if (row.locked || row.floor) {
        const capException = cls === 'purchase' && input.scope === 'website' && source === 'user' && input.amountCapMinor !== undefined
        const privateException = cls === 'private_network' && input.scope === 'website' && source === 'user' && !input.tool
        if (!capException && !privateException) throw new RuleError('locked_class', 'This kind of action cannot be set to Allow.')
      }
    }
    let amountCapMinor: number | undefined
    if (input.amountCapMinor !== undefined) {
      // allow + cap: the one way a locked purchase Ask becomes Allow (website, user-authored). ask/block + cap: "over $50" limits.
      const allowOk = input.decision !== 'allow' || input.scope === 'website'
      if (cls !== 'purchase' || input.scope === 'element' || !allowOk || !Number.isInteger(input.amountCapMinor) || input.amountCapMinor <= 0 || input.amountCapMinor > 1_000_000_000) {
        throw new RuleError('bad_cap', 'A spending limit needs Pay or buy, a website (or everywhere for Ask and Block) and a positive amount.')
      }
      amountCapMinor = input.amountCapMinor
    }
    // GUARD RULES2: a limit is in a currency, and is compared only with a total in the same one; a limit that allows paying needs it
    let amountCurrency: string | undefined
    if (amountCapMinor !== undefined && typeof input.amountCurrency === 'string') {
      const code = input.amountCurrency.toUpperCase()
      if (!(CAP_CURRENCY_CODES as readonly string[]).includes(code)) throw new RuleError('bad_cap', 'A spending limit needs a currency from the list.')
      amountCurrency = code
    }
    if (amountCapMinor !== undefined && input.decision === 'allow' && amountCurrency === undefined) throw new RuleError('bad_cap', 'A spending limit that allows paying needs a currency.')
    if (input.decision === 'allow' && cls === 'purchase' && amountCapMinor === undefined) {
      throw new RuleError('locked_class', 'Paying always asks unless you set a spending limit for a website.')
    }
    return { scope: input.scope, origin, element, actionClass: cls, tool: input.tool, toolHash: typeof input.toolHash === 'string' ? input.toolHash.slice(0, 80) : undefined, decision: input.decision, profileId: input.profileId, source, amountCapMinor, ...(amountCurrency ? { amountCurrency } : {}), note: input.note, ...(pathPrefix ? { pathPrefix } : {}), ...(input.readOnly === true ? { readOnly: true } : {}), ...(allowOnly ? { allowOnly } : {}), ...(input.expiresAt === null ? { clearExpiry: true } : typeof input.expiresAt === 'number' && Number.isFinite(input.expiresAt) && input.expiresAt > 0 ? { expiresAt: Math.floor(input.expiresAt) } : {}) }
  }

  private writeRevision(rule: StoredRule, change: RuleChange, by: RuleChangeBy, at: number): void {
    const { lastTriggeredAt: _ignored, ...plain } = rule
    void _ignored
    this.revisions.put({ id: `${rule.id}@${rule.revision}`, ruleId: rule.id, revision: rule.revision, rule: plain, change, by, at })
  }

  private rememberUndo(snapshots: Array<{ id: string; before: StoredRule | undefined }>): UndoToken {
    this.sweepUndos()
    const token = `undo_${this.newId()}`
    this.undos.set(token, { snapshots, expires: this.now() + 5 * 60_000 })
    return { token }
  }

  private sweepUndos(): void {
    const t = this.now()
    for (const [k, v] of this.undos) if (v.expires < t) this.undos.delete(k)
  }
}

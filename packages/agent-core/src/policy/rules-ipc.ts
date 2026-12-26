// SPDX-License-Identifier: AGPL-3.0-only
// Handlers for the rules / card IPC channels (contracts IPC_INVOKE: rules.list rules.upsert rules.delete rules.revisions
// rules.revert rules.backtest card.edit card.apply). F's bridge routes `acira-agent:<name>` to these after checking
// sender === panel; payloads are untrusted renderer input and are validated here again. Errors are thrown as
// "CODE: plain message" (the panel's IPC client turns that into IpcError.code).
//
//   rules.list      {}                                 -> { rules: StoredRule[], defaults: RuleDefaultInfo[] }
//   rules.upsert    RuleInput (id optional)            -> { rule, undo }          source is forced to 'user'
//   rules.delete    { id } | { reset: 'general'|'all' } -> { undo } | { removed, undo }
//   rules.revisions { id }                             -> { revisions: RuleRevision[] }
//   rules.revert    { id, revision } | { undo }        -> { rule, undo } | { undone }
//   rules.backtest  RuleInput                          -> { sample, changed, to: {ask, block, allow} }
//   card.edit       { cardId, edits?, addRules? }      -> PermissionCard (new draft revision)
//   card.apply      { cardId, edits?, addRules?, dontShowFor? } -> { applied, saved, card, undo }
//   card.discuss    { cardId?, runId?, ruleId?, text }  -> { understood, card?, notes: [{code, text}], source }   (plain-language rules)
// `undo` is an opaque token for the "Undo" toast: rules.revert({ undo }) restores the previous state.

import { z } from 'zod'
import type { ActionClass, Decision, PermissionCard, Rule } from '../contracts'
import { setPersonOwnClasses } from '../guard/delivered-view'
import { defaultRowFor, defaultRowsShown, GENERAL_ROW_LABELS } from './defaults' // CUT2A
import { matchOriginPattern } from './urls'
import { isVaultSigninClass } from '../vault/grants'
import type { ProfileRef } from '../contracts'
import { type CardEdit, type PolicyService } from './policy-engine'
import { NL_TEXT, type NlNote } from './rule-nl'
import { KNOWN_CLASSES, normalizeRuleOrigin, RuleError, type RuleInput, type RuleRevision, type StoredRule } from './rules-service'

/** One recent step as the rule check sees it. Everything is a class, a decision, a host or a ledger sentence: no page text, no typed value. */
export interface BacktestStep {
  id?: string
  actionClass?: ActionClass
  decision?: Decision
  /** The site's host ('' when the step was not on a site). */
  site?: string
  at?: number
  /** The step's template sentence (already scrubbed). */
  sentence?: string
  runId?: string
  step?: number
  /** Ids of the rules that decided it (a step decided by the rule being edited is changed by the edit even when it was a Block). */
  ruleIds?: string[]
  /** 'quarantine_engine': the safety check stopped it, which no rule of the person's can loosen. */
  decidedBy?: 'rule' | 'quarantine_engine'
}

/** A past action a candidate rule would have decided differently ("what would have changed"). */
export interface BacktestItem {
  id: string
  at?: number
  site: string
  sentence: string
  was: Decision
  would: Decision
  runId?: string
  step?: number
}

export interface BacktestResult {
  /** How many recent actions were looked at. */
  sample: number
  /** How many of them the rule would have decided differently. */
  changed: number
  /** What those became. */
  to: Record<Decision, number>
  /** True when any change moves toward Allow (or Block -> Ask): the rule lets Acira do more than before. */
  loosens: boolean
  /** The newest of the changed actions (at most 50), newest first. */
  items: BacktestItem[]
}

const RESTRICTIVENESS: Record<Decision, number> = { allow: 0, ask: 1, block: 2 }
const BACKTEST_ITEMS = 50

export interface RuleDefaultInfo {
  actionClass: ActionClass
  label: string
  ask_first: Decision
  read_only: Decision
  skip_confirmations: Decision
  locked: boolean
  floor: boolean
  note?: string
}

export interface RulesIpcDeps {
  service: PolicyService
  /** Recent decided steps for rules.backtest (newest last). The class and what was decided are enough; with the site, the sentence and the time the check can also list WHICH actions would change. Optional. */
  recentSteps?: () => BacktestStep[]
  /** What the run knows for plain-language rules: its accounts (labels/names) and the sites in play ("this site"). */
  contextFor?: (runId: string) => { profiles: ProfileRef[]; homeProfileId: string; activeSites?: string[] } | undefined
  /** R: emit RunEvent 'card' so the panel draws a card that card.discuss created or revised. */
  emitCard?: (card: PermissionCard, meta: { runId: string; kind: 'rule_change' | 'task' }) => void
  /** R: resume the run after a card is applied (markCardApplied, state running). */
  onCardApplied?: (e: { runId: string; cardId: string; applied: number; plan?: string[]; sample?: boolean; /** R101 W-RULES C: the applied card (its Before -> After view says what tightens), the task rules it wrote and the saved rules it wrote */ card?: PermissionCard; taskRules?: Rule[]; savedRules?: Rule[] }) => void
  /** Item 6: adds the plan / estimate / bulk offer to a TASK card, so an edited or applied revision keeps showing them. */
  decorateCard?: (card: PermissionCard) => PermissionCard
  /** SIMPLE1 (F1): in a cut build the default rows are the server's display cells; with none delivered yet, the Rules page asks for them itself (the decision service, display only, no task) instead of waiting for the first task. Absent = nothing to ask. */
  loadDefaultsView?: () => Promise<void>
}

/** Pseudo-run id for rule-change cards created from Settings (no task is running). */
export const SETTINGS_RUN = 'settings'

export class RulesIpcError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(`${code}: ${message}`)
    this.name = 'RulesIpcError'
  }
}

const classSchema = z.string().refine((c) => KNOWN_CLASSES.has(c), 'Unknown kind of action')
const decisionSchema = z.enum(['allow', 'ask', 'block'])
const elementSchema = z
  .object({
    origin: z.string().max(200),
    role: z.string().max(40).optional(),
    namePattern: z.string().max(200).optional(),
    urlPattern: z.string().max(300).optional(),
    // S2 (RU-2): stable attributes of a picked element
    attrs: z
      .object({ id: z.string().max(200).optional(), nameAttr: z.string().max(200).optional(), testId: z.string().max(200).optional(), ariaLabel: z.string().max(200).optional(), formAction: z.string().max(300).optional(), hrefTarget: z.string().max(300).optional(), fieldSet: z.string().max(40).optional() })
      .strip()
      .optional(),
  })
  .strip()

const ruleInput = z
  .object({
    id: z.string().max(80).optional(),
    scope: z.enum(['general', 'website', 'element']),
    origin: z.string().max(200).optional(),
    element: elementSchema.optional(),
    actionClass: classSchema,
    tool: z.string().max(120).optional(),
    decision: decisionSchema,
    profileId: z.string().max(80).optional(),
    amountCapMinor: z.number().int().positive().max(1_000_000_000).optional(),
    amountCurrency: z.string().regex(/^[A-Za-z]{3}$/).optional(),
    note: z.string().max(200).optional(),
    // S2 (RU-3): website rule scope and path
    originScope: z.enum(['exact', 'subdomains']).optional(),
    pathPrefix: z.string().max(200).optional(),
    // S2: read-only site
    readOnly: z.boolean().optional(),
    // VAULT2: an Allow grant for the vault ends at this time (null = no end)
    expiresAt: z.number().int().positive().nullable().optional(),
  })
  // A full Rule object is accepted too (harnesses and older panels send one): layer, locked, source, revision,
  // createdAt and runId are not honored, saved rules are always layer 'user', unlocked, source 'user'.
  .strip()

const cardEdit = z
  .object({
    ruleId: z.string().max(200),
    decision: decisionSchema.optional(),
    checked: z.boolean().optional(),
    enabled: z.boolean().optional(),
    scope: z.enum(['task', 'saved']).optional(),
    remove: z.boolean().optional(),
  })
  .strict()

const proposalSchema = z
  .object({
    scope: z.enum(['general', 'website', 'element']),
    origin: z.string().max(200).optional(),
    element: elementSchema.optional(),
    actionClass: classSchema,
    decision: decisionSchema,
    reason: z.enum(['user_asked', 'task_needs', 'safety']).default('user_asked'),
    /** Rows added in the trusted panel (Add rule) may carry a spending limit and an account. */
    amountCapMinor: z.number().int().positive().max(1_000_000_000).optional(),
    amountCurrency: z.string().regex(/^[A-Za-z]{3}$/).optional(),
    profileId: z.string().max(80).optional(),
  })
  .strict()

const discuss = z.object({ cardId: z.string().max(200).optional(), runId: z.string().max(200).optional(), ruleId: z.string().max(200).optional(), text: z.string().min(1).max(500) }).strict()

const schemas = {
  discuss,
  list: z.object({}).passthrough().optional(),
  upsert: ruleInput,
  delete: z.union([z.object({ id: z.string().max(80) }).strict(), z.object({ reset: z.enum(['general', 'all']) }).strict()]),
  revisions: z.object({ id: z.string().max(80) }).strict(),
  revert: z.union([z.object({ id: z.string().max(80), revision: z.number().int().positive() }).strict(), z.object({ undo: z.string().max(120) }).strict()]),
  backtest: ruleInput,
  cardEdit: z.object({ cardId: z.string().max(200), edits: z.array(cardEdit).max(40).default([]), addRules: z.array(proposalSchema).max(10).default([]) }).strict(),
  cardDiscard: z.object({ cardId: z.string().max(200) }).strict(),
  cardApply: z
    .object({
      cardId: z.string().max(200),
      edits: z.array(cardEdit).max(40).default([]),
      addRules: z.array(proposalSchema).max(10).default([]),
      /** Hostnames or origins ("bluebottle.com"). */
      dontShowFor: z.array(z.string().max(200)).max(8).default([]),
      /** Item 6: the plan as the person left it (3-6 one-line bullets; they may have edited it). Not enforced. */
      plan: z.array(z.string().max(300)).max(8).optional(),
      /** Item 6: "run on the first 3 first" was ticked on a bulk task. */
      sample: z.boolean().optional(),
      /** R101 W-RULES C: the scope chip of a Before -> After card (this chat / always). Honoured only for a card that changes sites or rows from the person's words (card.change). */
      scope: z.enum(['task', 'saved']).optional(),
    })
    .strict(),
}

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const r = schema.safeParse(value ?? {})
  if (!r.success) throw new RulesIpcError('INVALID_ARGS', r.error.issues[0]?.message ?? 'Invalid request.')
  return r.data
}

function wrap<T>(fn: () => T): T {
  try {
    return fn()
  } catch (e) {
    if (e instanceof RuleError) throw new RulesIpcError(`RULE_${e.code.toUpperCase()}`, e.message)
    if (e instanceof RulesIpcError) throw e
    const message = e instanceof Error ? e.message : 'Something went wrong.'
    throw new RulesIpcError('CARD_STALE', message)
  }
}

/** Plain-language copy for a parser note (a fixed template; the only dynamic part is a site the parser itself resolved). */
export function noteText(n: NlNote): string {
  if (n.code === 'guessed_site' && n.values?.site) return `I took the website to be ${n.values.site}. ${NL_TEXT.guessed_site}`
  return NL_TEXT[n.code]
}

/** The origin pattern a website rule would be stored with (the new-rule defaults of rules-service: Block / Ask cover subdomains, Allow is exact), for matching past steps by host. */
function backtestPattern(input: { origin?: string; decision: Decision; originScope?: 'exact' | 'subdomains'; id?: string }): string | undefined {
  const origin = input.origin ? normalizeRuleOrigin(input.origin) : undefined
  if (!origin || origin === '*' || origin.startsWith('mcp:')) return origin
  const scope = input.originScope ?? (input.id ? undefined : input.decision === 'allow' ? 'exact' : 'subdomains')
  if (scope === 'subdomains') return origin.replace('://*.', '://').replace('://', '://*.')
  if (scope === 'exact') return origin.replace('://*.', '://')
  return origin
}

export function ruleDefaultsInfo(): RuleDefaultInfo[] {
  const labels = new Map(GENERAL_ROW_LABELS.map((l) => [l.actionClass, l.label]))
  const order = new Map(GENERAL_ROW_LABELS.map((l, i) => [l.actionClass, i]))
  // CUT2A: the rows shown are defaults.ts `defaultRowsShown()` (Acira's rows; in a cut build the server-delivered cells, or none: `defaultsAvailable()`)
  return (defaultRowsShown() ?? []).map((r) => ({
    actionClass: r.actionClass,
    label: labels.get(r.actionClass) ?? r.actionClass,
    ask_first: r.ask_first,
    read_only: r.read_only,
    skip_confirmations: r.skip_confirmations,
    locked: r.locked,
    floor: r.floor,
    ...(r.note ? { note: r.note } : {}),
  })).sort((a, b) => (order.get(a.actionClass) ?? 99) - (order.get(b.actionClass) ?? 99))
}

/** CUT2A: false only in a cut build before the server delivered any row (the rules page then says the defaults are not available while offline). */
export function defaultsAvailable(): boolean {
  return defaultRowsShown() !== undefined
}

export type RulesIpcHandlers = ReturnType<typeof createRulesIpc>

export function createRulesIpc(deps: RulesIpcDeps) {
  const { service } = deps
  const rules = service.rules

  const toWire = (input: z.infer<typeof ruleInput>): RuleInput => input as unknown as RuleInput

  /** VAULT2: the task-level Allow rules (this task only, or from a plan card) for the vault on the same site end now. */
  const endVaultTaskGrants = (saved: Pick<Rule, 'origin' | 'actionClass'>): void => {
    if (!saved.origin || !isVaultSigninClass(saved.actionClass)) return
    const origin = saved.origin
    service.revokeTaskGrants((r) => r.decision === 'allow' && isVaultSigninClass(r.actionClass) && !!r.origin && (r.origin === origin || matchOriginPattern(origin, r.origin, false)))
  }

  setPersonOwnClasses(() => new Set(rules.list().filter((r) => r.scope === 'general' && !r.profileId && r.decision !== 'allow').map((r) => r.actionClass as string))) // RULES11
  // SIMPLE1 (F1): one request at a time, and not again within 5 s of the last try (offline: the page says so, and the next open tries again)
  let defaultsPending: Promise<void> | undefined
  let defaultsTriedAt = 0
  const ensureDefaultsView = (): Promise<void> => {
    if (defaultsPending) return defaultsPending
    if (!deps.loadDefaultsView || Date.now() - defaultsTriedAt < 5_000) return Promise.resolve()
    defaultsTriedAt = Date.now()
    defaultsPending = deps.loadDefaultsView().catch(() => undefined).finally(() => { defaultsPending = undefined })
    return defaultsPending
  }

  return {
    'rules.list': async (args?: unknown): Promise<{ rules: StoredRule[]; defaults: RuleDefaultInfo[] }> => {
      parse(schemas.list, args)
      if (!defaultsAvailable() || rules.list().some((r) => r.scope === 'general' && r.decision !== 'allow')) await ensureDefaultsView() // RULES8 / RULES11: Acira's own defaults, fetched again (at most every 5 s, one at a time) while the person has a General Ask / Block of their own (a permit grid carries it as a locked cell) // SIMPLE1 (F1): signed in, nothing delivered yet: fetch now, not after the first task
      return { rules: rules.list(), defaults: ruleDefaultsInfo(), ...(defaultsAvailable() ? {} : { defaultsUnavailable: true }) } // CUT2A
    },

    'rules.upsert': async (args: unknown): Promise<{ rule: StoredRule; undo: string }> =>
      wrap(() => {
        const input = parse(schemas.upsert, args)
        // saved rules are edited by the person in the trusted panel: source is always 'user'
        const r = rules.save(toWire(input), 'user')
        // VAULT2: a site on the sign-in list set to Ask or Never ends what a running task was allowed there
        if (r.rule.scope === 'website' && r.rule.decision !== 'allow') endVaultTaskGrants(r.rule)
        return { rule: r.rule, undo: r.undo.token }
      }),

    'rules.delete': async (args: unknown): Promise<{ undo: string; removed?: number }> =>
      wrap(() => {
        const input = parse(schemas.delete, args)
        if ('reset' in input) {
          const r = rules.resetToDefaults({ all: input.reset === 'all' })
          return { removed: r.removed, undo: r.undo.token }
        }
        const gone = rules.get(input.id)
        const out = { undo: rules.delete(input.id, 'user').undo.token }
        // VAULT2: removing a site's Allow ends the grant at once, also for a task that is running
        if (gone && gone.scope === 'website' && gone.decision === 'allow') endVaultTaskGrants(gone)
        return out
      }),

    'rules.revisions': async (args: unknown): Promise<{ revisions: RuleRevision[] }> =>
      wrap(() => ({ revisions: rules.revisionsOf(parse(schemas.revisions, args).id) })),

    'rules.revert': async (args: unknown): Promise<{ rule: StoredRule; undo: string } | { undone: boolean }> =>
      wrap(() => {
        const input = parse(schemas.revert, args)
        if ('undo' in input) return { undone: rules.undo(input.undo) }
        const r = rules.revert(input.id, input.revision, 'user')
        return { rule: r.rule, undo: r.undo.token }
      }),

    /**
     * How a rule would have changed the recent decisions, from what the ledger recorded ("In your last 200 actions, this rule would have changed 3").
     * Read-only: nothing is run again and no decision path is involved. It follows the same lattice the engine enforces, so it does not promise more than a save
     * would do: a Block (a floor, a locked default or the safety check) is never loosened by another rule, a locked class cannot be Allowed except with a spending
     * limit, and a step the rule being EDITED decided is changed by the edit. An element rule is not checked (the ledger keeps no element).
     */
    'rules.backtest': async (args: unknown): Promise<BacktestResult> =>
      wrap(() => {
        const input = parse(schemas.backtest, args)
        const steps = deps.recentSteps?.() ?? []
        const to: Record<Decision, number> = { allow: 0, ask: 0, block: 0 }
        const items: BacktestItem[] = []
        let loosens = false
        let changed = 0
        const pattern = input.scope === 'website' ? backtestPattern(input) : undefined
        const lockedAllow =
          input.decision === 'allow' &&
          input.actionClass !== '*' &&
          (defaultRowFor(input.actionClass as ActionClass).locked || defaultRowFor(input.actionClass as ActionClass).floor) &&
          !(input.actionClass === 'purchase' && input.scope === 'website' && input.amountCapMinor !== undefined)
        const looks: ReadonlySet<string> = new Set(['read', 'navigate', 'nav_new_origin', 'tab_open', 'connector_read'])
        for (const s of input.scope === 'element' ? [] : steps) {
          if (!s.actionClass || !s.decision) continue
          if (input.actionClass !== '*' && input.actionClass !== s.actionClass) continue
          if (input.readOnly && looks.has(s.actionClass)) continue
          if (input.scope === 'website' && (!pattern || !s.site || !matchOriginPattern(pattern, `https://${s.site}`, false))) continue
          const would: Decision = input.readOnly ? 'ask' : input.decision
          const decidedByThis = Boolean(input.id && s.ruleIds?.includes(input.id))
          if (!decidedByThis) {
            if (s.decision === 'block' && would !== 'block') continue // Block always wins over another rule
            if (s.decidedBy === 'quarantine_engine' && would !== 'block') continue // the safety check's stop is not a rule of the person's
            if (lockedAllow && would === 'allow') continue // a save would be refused, so nothing would change
          }
          if (would === s.decision) continue
          changed++
          to[would]++
          if (RESTRICTIVENESS[would] < RESTRICTIVENESS[s.decision]) loosens = true
          items.push({
            id: s.id ?? `${changed}`,
            ...(s.at !== undefined ? { at: s.at } : {}),
            site: s.site ?? '',
            sentence: s.sentence ?? '',
            was: s.decision,
            would,
            ...(s.runId ? { runId: s.runId } : {}),
            ...(s.step !== undefined ? { step: s.step } : {}),
          })
        }
        return { sample: steps.length, changed, to, loosens, items: items.reverse().slice(0, BACKTEST_ITEMS) }
      }),

    'card.edit': async (args: unknown): Promise<PermissionCard> =>
      wrap(() => {
        const input = parse(schemas.cardEdit, args)
        const card = service.editCard(input.cardId, input.edits as CardEdit[], input.addRules as never)
        return deps.decorateCard ? deps.decorateCard(card) : card
      }),

    /** "Discuss a rule" and plain-language rules in chat: a sentence becomes a proposed-rule card (or edits the open one). Nothing applies. */
    'card.discuss': async (args: unknown): Promise<{ understood: boolean; card?: PermissionCard; notes: Array<{ code: string; text: string; values?: Record<string, string> }>; source: 'rules' | 'model' | 'none' }> => {
      const input = parse(schemas.discuss, args)
      // Settings has no run: its cards live under the pseudo-run 'settings' (never emitted to a chat)
      const runId = input.runId ?? (input.cardId ? undefined : SETTINGS_RUN)
      const ctx = runId ? deps.contextFor?.(runId) : undefined
      let out: Awaited<ReturnType<typeof service.discussCard>>
      try {
        out = await service.discussCard({
          ...(input.cardId ? { cardId: input.cardId } : {}),
          ...(runId ? { runId } : {}),
          ...(input.ruleId ? { ruleId: input.ruleId } : {}),
          text: input.text,
          ...(ctx ? { profiles: ctx.profiles, homeProfileId: ctx.homeProfileId, ...(ctx.activeSites ? { activeSites: ctx.activeSites } : {}) } : {}),
        })
      } catch (e) {
        throw new RulesIpcError('CARD_STALE', e instanceof Error ? e.message : 'That card is no longer open.')
      }
      if (out.card && out.understood && out.card.runId !== SETTINGS_RUN) deps.emitCard?.(out.card, { runId: out.card.runId, kind: 'rule_change' })
      const notes = out.notes.map((n: NlNote) => ({ code: n.code, text: noteText(n), ...(n.values ? { values: n.values } : {}) }))
      return { understood: out.understood, ...(out.card ? { card: out.card } : {}), notes, source: out.source }
    },

    /** R101 W-RULES C: Cancel on a Before -> After card closes the draft for good (a reload does not bring it back). Nothing was applied. */
    'card.discard': async (args: unknown): Promise<{ ok: true }> =>
      wrap(() => {
        service.discardCard(parse(schemas.cardDiscard, args).cardId, 'person')
        return { ok: true as const }
      }),

    'card.apply': async (args: unknown): Promise<{ applied: number; saved: number; card: PermissionCard; undo: string[] }> =>
      wrap(() => {
        const input = parse(schemas.cardApply, args)
        const sites = input.dontShowFor.map((s) => normalizeRuleOrigin(s)).filter((s): s is string => Boolean(s) && s !== '*')
        const res = service.applyCard(input.cardId, { edits: input.edits as CardEdit[], addRules: input.addRules as never, dontShowAgainFor: sites, ...(input.scope ? { scope: input.scope } : {}) })
        deps.onCardApplied?.({ runId: res.card.runId, cardId: res.card.cardId, applied: res.taskRules.length + res.savedRules.length, card: res.card, taskRules: res.taskRules, savedRules: res.savedRules, ...(input.plan ? { plan: input.plan } : {}), ...(input.sample ? { sample: true } : {}) })
        return { applied: res.taskRules.length, saved: res.savedRules.length, card: deps.decorateCard ? deps.decorateCard(res.card) : res.card, undo: res.undo.map((u) => u.token) }
      }),
  }
}

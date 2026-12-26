// SPDX-License-Identifier: AGPL-3.0-only
// The complete PolicyEngine: classify + evaluate (engine.ts) plus the permission-card lifecycle (card.ts):
// buildCard -> (editCard)* -> applyCard. Task rules apply only after applyCard; nothing runs before Run.
// Panel edits arrive through trusted IPC (card.edit / card.apply) and are re-validated here: a human edit may
// loosen an unlocked row, but never a locked one, and an unchecked suggestion never becomes a rule.

import type { ActionClass, CardRow, Decision, PermissionCard, PolicyEngine, Posture, ProfileRef, Rule, RuleChangeView, RuleProposal } from '../contracts'
import { registrableDomain } from './urls'
import { buildPermissionCard, type CardBuildInput, effectiveFor, groupRows, permittedEffect, type RuleProposalX, ruleKey, sanitizeProposal, shadowedRowIds, siteInMessage, withRowFacts } from './card'
import { decisionFromText, looksLikeRuleRequest, type NlContext, type NlNote, parseRuleRequest, type ParsedRequest, type ParsedRule, wantsStandingRule } from './rule-nl'
import { createPolicyEngineCore, type PolicyEngineDeps, type PolicyEngineImpl } from './engine-core' // CUT2A
import { aiCheckPlan } from './ai-check'
import { VAULT_CARD_ROW_IDS } from './task-facts'
import { vetPlanSites } from './plan-sites'
import { sensitiveCategoryOfUrl } from './sensitive-sites'
import { type RuleInput, type UndoToken } from './rules-service'
import type { ReviewPrefs } from './review-prefs'
import { type BeforeCells, beforeOf, isLimitRule, limitRuleOf, splitTightening } from './task-limits'
import { GUARD_CUT } from '../guard/cut/flag' // FIX16 (R6-05): a release build has no evaluation of the rules: the Before of a worded change is the server's cell or unknown
import { askBeforeEverythingRules } from './eval-collect' // CUT2A
import { noteCardEnd } from '../guard/telemetry/observer' // TELEM9 (A): the answered card is told to the report's observer (a count, never an effect on the card)
import { cardRuleId, siteTag } from './rule-ids' // FIX9: a rule id is an opaque token (never carries a site)

export interface CardEdit {
  /** CardRow.rule.id */
  ruleId: string
  decision?: Decision
  /** For suggestions: true = apply it, false = leave it out. */
  checked?: boolean
  /** Panel wire name for `checked` (U's CardEdit). */
  enabled?: boolean
  /** "This task | Always on <site>": 'saved' also writes the row to the saved rules on Apply. */
  scope?: 'task' | 'saved'
  remove?: boolean
}

export interface CardApplyOptions {
  edits?: readonly CardEdit[]
  /** Rows the person added in the card ("Add rule"): untrusted shape, validated like proposals. */
  addRules?: readonly RuleProposalX[]
  /** "Don't show this for <site> again": save the card's non-loosening rows as that site's saved rules. */
  dontShowAgainFor?: readonly string[]
  /** R101 W-RULES C: the scope chip of a Before -> After card: this chat ('task') or always ('saved'). Only for a card the person's own words made (card.change); any other card keeps its own target. */
  scope?: 'task' | 'saved'
}

export interface CardApplyResult {
  card: PermissionCard
  /** Rules now in force for the run (layer task). */
  taskRules: Rule[]
  /** Rules written to the saved rule set (target 'saved', or "don't show again"). */
  savedRules: Rule[]
  undo: UndoToken[]
  /** R moves the run to this state after a successful apply. */
  runState: 'running'
}

/**
 * Optional model fallback for plain-language rules the deterministic parser did not understand. It returns proposals the caller has
 * ALREADY checked against the person's words (see rule-nl-model.ts); they still become unchecked suggestions when looser than the default.
 */
export type RuleProposer = (text: string, ctx: NlContext, signal?: AbortSignal) => Promise<RuleProposalX[]>

export interface ProposeFromTextInput {
  runId: string
  /** The person's OWN message (never page or model text). */
  text: string
  profiles: ProfileRef[]
  homeProfileId: string
  /** Origins of the task's sites / the current tab ("this site"). */
  activeSites?: string[]
  posture?: Posture
  /** Overrides what the wording implies ("for this task" -> task). */
  target?: 'task' | 'saved'
  signal?: AbortSignal
  /** R101 CARD: the plan card of this task shows "only on X" as its WHERE row (a task Block on every other site): the sentence's site allow-list is not also a change card. Only for the words typed before the task starts. */
  claimOnlyOn?: boolean
  /** FIX16 (R6-05): the server's delivered cell of a kind of action at a site (the run's permit grid), when the run has one: the Before of a change in a release build (task-limits.ts BeforeCells). */
  before?: BeforeCells['before']
}

/** R101 CARD (Layer B): what the AI's check of the task may add to the open card. */
export interface AiRowsMeta {
  model?: string
  /** R101 CARD2: the plan lines the check returned (untrusted text, cleaned by aiCheckPlan). Attached to the card only when it has none. */
  plan?: readonly string[]
  /** DEMO-A2: the organisation's site lists (LAND26): a site it does not allow is never put on the card as the assistant's proposal. */
  siteAllowed?: (origin: string) => boolean
}

/** DEMO-A2: the kinds of action that are an INTENT the person put in words ("send an e-mail", "create a sheet / write into a document"): a site the assistant proposes for one of these, on a card from the person's words, is a row of that card. */
const INTENT_SITE_CLASSES: ReadonlySet<string> = new Set(['send_message', 'input_text'])
/** At most this many sites are put on a card this way; every other site still asks as before. */
const MAX_FOLDED_SITES = 3
/** A site as a bare lower-case host: a card names its sites as bare hosts or as origins, a proposal as either. */
const hostKey = (s: string): string => s.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^\*\./, '').replace(/^www\./, '').replace(/[/?#].*$/, '').replace(/\.$/, '')
/** Fewer rows than this are added by the AI's check: a card that grows is a card nobody reads. */
export const MAX_AI_ROWS = 4

export interface ProposeFromTextResult {
  /** The proposed-rule card (draft). Absent when nothing could be understood. */
  card?: PermissionCard
  understood: boolean
  /** Template codes with values; copy lives in NL_TEXT. */
  notes: NlNote[]
  source: 'rules' | 'model' | 'none'
}

export interface DiscussInput {
  /** The open card the person is discussing (Discuss a rule), if any. */
  cardId?: string
  /** Needed when there is no card yet. */
  runId?: string
  /** The row the person tagged ("make it ask"). */
  ruleId?: string
  text: string
  profiles?: ProfileRef[]
  homeProfileId?: string
  activeSites?: string[]
  signal?: AbortSignal
}

export interface PolicyServiceDeps extends PolicyEngineDeps {
  /** Model fallback for plain-language rules (rule-nl-model.ts createStructuredRuleProposer). */
  ruleProposer?: RuleProposer
  /** Posture of the run (chip). Defaults to ask_first. */
  runPosture?: (runId: string) => Posture
  now?: () => number
  /** S2 (CH-3): the person's card-skip preferences (Settings). Absent = only read-only tasks skip the card. */
  reviewPrefs?: () => ReviewPrefs
  /** S2 (CH-3): "Don't show this for <site> again" (normalized origins) -> the reviewed-sites setting. */
  addReviewedSites?: (sites: readonly string[]) => void
}

export interface PolicyService extends PolicyEngineImpl {
  /** contracts.PolicyEngine.buildCard */
  buildCard: PolicyEngine['buildCard']
  /** Card for `i`, registered as a draft (previous draft of the run is superseded). */
  buildCardX(i: Omit<CardBuildInput, 'savedRules' | 'previous' | 'posture'> & { posture?: Posture }): PermissionCard
  getCard(cardId: string): PermissionCard | undefined
  cardsFor(runId: string): PermissionCard[]
  cardTarget(cardId: string): 'task' | 'saved' | undefined
  /** A new draft revision with the edits applied (diff vs the previous one in previousDecision). */
  editCard(cardId: string, edits: readonly CardEdit[], addRules?: readonly RuleProposalX[]): PermissionCard
  applyCard(cardId: string, opts?: CardApplyOptions): CardApplyResult
  /** The person closed the card or Stopped: nothing applies. */
  /** `by: 'person'` = the person pressed Cancel (the report's card answer); the agent's own replacement of a card is not an answer */
  discardCard(cardId: string, by?: 'person'): void
  /**
   * C27 (agent UI pass): a rule-change card made of the person's own words that would make the gate STRICTER (no Allow row) is open for this run. Such a card holds the run:
   * no step is taken until it is answered. A card that would loosen anything never holds a run.
   */
  tighteningChangeOpen(runId: string): boolean
  /** C27: resolves when the run's open rule-change card is applied ('applied'), closed or replaced by nothing ('dismissed'), or the run ends / is stopped ('stopped'). */
  waitForChangeAnswer(runId: string, signal: AbortSignal): Promise<'applied' | 'dismissed' | 'stopped'>
  /**
   * R101 CARD (Layer B): the AI's check of the task finished: its proposals are merged into the run's OPEN task card as a new revision, and nothing else. It can only ADD rows that tighten (Ask / Block),
   * or mark a kind of action or a site the card does not have as "Suggested by the AI" at the verdict that already applies (never looser than the defaults, a saved rule or a floor); it never touches,
   * loosens or removes a row the engine put there. Undefined when there is no open task card (the person already pressed Run, or Stopped): a late check is dropped.
   */
  addAiRows(runId: string, proposals: readonly unknown[], meta?: AiRowsMeta): PermissionCard | undefined
  /** R101 CARD (Layer B): mark the open task card's check as finished with nothing to add (timeout, failure, nothing new); a new revision without the "checking" line. Undefined when no card is open. */
  settleAiCheck(runId: string): PermissionCard | undefined
  /**
   * "Ask me before everything" was applied (a rules card: "Applied to this chat") after the task card was drawn: the OPEN task card becomes a new revision with no Allow row (rows, connected apps and
   * flows), as a card built now would be. Undefined when there is no open task card, the rule is not on, or the card already lists nothing without asking.
   */
  settleAskEverything(runId: string): PermissionCard | undefined
  /** Plain language -> a proposed-rule card (deterministic parser). Nothing applies until applyCard. */
  proposeFromText(i: ProposeFromTextInput): ProposeFromTextResult
  /** Same, with the model fallback when the parser did not understand. */
  proposeFromTextAsync(i: ProposeFromTextInput): Promise<ProposeFromTextResult>
  /** "Discuss a rule": edit the open card from a sentence, or start a rule-change card. */
  discussCard(i: DiscussInput): Promise<ProposeFromTextResult & { card?: PermissionCard }>
  /** R: is this user message a rule statement (-> a rule-change card) or a task? */
  interpretUserMessage(i: ProposeFromTextInput): { kind: 'task' } | { kind: 'rule_request'; result: ProposeFromTextResult }
  /**
   * R101 NEG: the words of the person's own task. A limit in them that can only TIGHTEN what applies (decided here from the parsed rule and the effective policy, never from the wording)
   * is applied at once as a task rule of this run (`applied`; never saved), and only what would loosen, or a site list, still comes back as a card (`next`, as interpretUserMessage).
   */
  interpretTaskWords(i: ProposeFromTextInput): { applied: Rule[]; next: { kind: 'task' } | { kind: 'rule_request'; result: ProposeFromTextResult } }
  /** Resolves with the apply result (any revision of the run's card), or null on Stop / discard / run end. */
  waitForApply(runId: string, signal: AbortSignal): Promise<CardApplyResult | null>
}

interface Entry {
  card: PermissionCard
  /** 'change' = a rule-change card (plain language or target saved); it never blocks the run. */
  kind: 'task' | 'change'
  input: Omit<CardBuildInput, 'savedRules' | 'previous' | 'posture'>
  target: 'task' | 'saved'
  /** Per-row scope toggles chosen in the card (rule id -> where the rule is kept). */
  rowScopes: Map<string, 'task' | 'saved'>
  /** Set when the run that proposed an open rule-change card ended: the card stays usable until this time (RULE_CARD_KEEP_MS). */
  keptUntil?: number
  /** Q2: which card of the run this is (1, 2, ...): part of the id, so two distinct cards never share one. Revisions keep it. */
  cardNo?: number
}

/**
 * A proposed rule change ("never buy anything over $50 on shop") is applied by the person AFTER the run that proposed it has ended:
 * the model finishes its sentence about 2 s later and tells them to press Apply. Dogfood (E, real browser): every Apply later than a
 * few seconds failed with "That card is no longer open." because clearRun dropped the card with the run. An OPEN rule-change card now
 * outlives its run for this long; everything else the run owned is still dropped at once.
 */
export const RULE_CARD_KEEP_MS = 30 * 60_000

const RANK: Record<Decision, number> = { allow: 0, ask: 1, block: 2 }

export function createPolicyEngine(deps: PolicyServiceDeps = {}): PolicyService {
  const core = createPolicyEngineCore(deps)
  const now = deps.now ?? (() => Date.now())
  const cards = new Map<string, Entry>()
  /** Q2: last card number issued per run and kind (`${runId}|task` / `${runId}|change`). */
  const cardNumbers = new Map<string, number>()
  const waiters = new Map<string, Set<(r: CardApplyResult | null) => void>>()
  /** C27: who waits for the open rule-change card of a run to be answered. */
  const changeWaiters = new Map<string, Set<(r: 'applied' | 'dismissed' | 'stopped') => void>>()
  const resolveChange = (runId: string, r: 'applied' | 'dismissed' | 'stopped'): void => {
    const set = changeWaiters.get(runId)
    if (!set) return
    if (r !== 'stopped' && latestDraft(runId, 'change')) return // another revision of the card is still open: the answer is still to come
    changeWaiters.delete(runId)
    for (const done of set) done(r)
  }
  const resolveWaiters = (runId: string, r: CardApplyResult | null): void => {
    const set = waiters.get(runId)
    if (!set) return
    waiters.delete(runId)
    for (const done of set) done(r)
  }
  const posture = (runId: string): Posture => deps.runPosture?.(runId) ?? 'ask_first'

  const kindOfInput = (i: { trusted?: boolean; target?: 'task' | 'saved' }): 'task' | 'change' => (i.trusted || i.target === 'saved' ? 'change' : 'task')

  function latestDraft(runId: string, kind: 'task' | 'change'): Entry | undefined {
    let best: Entry | undefined
    for (const e of cards.values()) if (e.card.runId === runId && e.kind === kind && e.card.state === 'draft' && (!best || e.card.revision > best.card.revision)) best = e
    return best
  }

  /** A card, unless it was kept past the end of its run and the keep time is over (then it is dropped here). */
  function liveEntry(cardId: string): Entry | undefined {
    const e = cards.get(cardId)
    if (e && e.keptUntil !== undefined && e.keptUntil < now()) {
      cards.delete(cardId)
      return undefined
    }
    return e
  }

  function supersede(runId: string, kind: 'task' | 'change', except?: string): void {
    for (const [id, e] of cards) {
      if (e.card.runId === runId && e.kind === kind && e.card.state === 'draft' && id !== except) cards.set(id, { ...e, card: { ...e.card, state: 'superseded' } })
    }
  }

  /** UPLOAD1: what an edit of a row is judged against: the task permit's cell of its kind at its site when the card carries one (a release build has no evaluation of the rules), else today's rules. */
  function rowEff(entry: Entry, rule: Rule): { decision: Decision; locked: boolean } | undefined {
    if (rule.actionClass === '*') return undefined
    const origin = rule.origin ?? rule.element?.origin
    return permittedEffect(entry.input, rule.actionClass, origin) ?? effectiveFor(rule.actionClass, origin, posture(entry.card.runId), core.rules.list(), entry.input.homeProfileId)
  }

  /**
   * UPLOAD1 (founder, 17 Dec 2026: "Allow" on the card's "Upload a file" row did nothing): the loosest decision `editRowsOnly` takes on this row. The panel's menu offered every choice on a row that was not itself
   * locked, and a choice looser than a LOCKED verdict of the kind (Pay or buy; in a release build the strict stand-in, a locked Ask, wherever the task permit holds no cell) or than the person's saved rule was
   * dropped without a word. The row now says it (`CardRow.loosest`): the menu offers exactly what is taken here, and says why. Same reading as the edit, so the two cannot disagree.
   */
  function loosestOf(entry: Entry, row: CardRow): Decision | undefined {
    const r = row.rule
    if (row.role === 'where' || r.actionClass === '*') return undefined
    if (r.layer === 'task') {
      if (VAULT_CARD_ROW_IDS.some((x) => r.id.includes(x))) return undefined
    } else {
      if (r.locked) return undefined // the row's own lock says it (the menu offers only stricter choices)
      if (r.layer !== 'default') return r.decision === 'allow' ? undefined : r.decision // the person's saved rule: a card only makes it stricter
    }
    const eff = rowEff(entry, r)
    return eff?.locked && eff.decision !== 'allow' ? eff.decision : undefined
  }

  function withLoosest(entry: Entry, card: PermissionCard): PermissionCard {
    return {
      ...card,
      rows: card.rows.map((row) => {
        const { loosest: _was, keep: _kept, ...rest } = row
        void _was
        void _kept
        const l = loosestOf(entry, row)
        return { ...rest, ...(l ? { loosest: l } : {}), ...(!card.change && row.rule.layer === 'task' && row.rule.scope === 'website' && keepsRow(entry, row.rule.id) ? { keep: 'saved' as const } : {}) }
      }),
    }
  }
  /** RULED 25 Dec 2026 (review round, N2): is the row kept as a lasting rule when the card is applied: the person's own choice on the row, else where the card itself applies. What the card shows and what applyCard stores ask this one place. */
  const keepsRow = (entry: Entry, ruleId: string): boolean => (entry.rowScopes.get(ruleId) ?? entry.target) === 'saved'

  function buildCardX(i: Omit<CardBuildInput, 'savedRules' | 'previous' | 'posture'> & { posture?: Posture }): PermissionCard {
    const kind = kindOfInput(i)
    const prev = latestDraft(i.runId, kind)
    let review: ReviewPrefs | undefined
    try {
      review = deps.reviewPrefs?.()
    } catch {
      review = undefined
    }
    // Q2: every NEW card of a run gets its own id. A second card after the first was applied used to reuse `card_<run>_1` (the revision
    // restarted at 1), so the panel and the phone, which dedupe cards by id, dropped it, and the applied card's entry was overwritten.
    // A re-proposal or an edit of the OPEN card keeps its number and bumps the revision (the diff base), as before.
    const counterKey = `${i.runId}|${kind}`
    const cardNo = prev ? prev.cardNo ?? 1 : (cardNumbers.get(counterKey) ?? 0) + 1
    if (!prev) cardNumbers.set(counterKey, cardNo)
    const revision = (prev?.card.revision ?? 0) + 1
    const prefix = kind === 'change' ? 'rulechange' : 'card'
    const idPrefix = i.idPrefix ?? (cardNo === 1 ? `${prefix}_${i.runId}_${revision}` : `${prefix}_${i.runId}_c${cardNo}_${revision}`)
    const limitRows = i.limits ?? (kind === 'task' && (i.target ?? 'task') === 'task' && !i.trusted ? core.taskRules(i.runId).filter(isLimitRule) : undefined)
    const built = buildPermissionCard({ ...i, ...(limitRows?.length ? { limits: limitRows } : {}), ...(kind === 'task' && (i.target ?? 'task') === 'task' && !i.trusted ? { taskRules: core.taskRules(i.runId) } : {}), idPrefix, posture: i.posture ?? posture(i.runId), savedRules: core.rules.list(), previous: prev?.card, now: i.now ?? now(), ...(review ? { review } : {}) })
    supersede(i.runId, kind)
    const entry: Entry = { card: built, kind, input: i, target: i.target ?? 'task', rowScopes: new Map(), cardNo }
    const card = withLoosest(entry, built)
    cards.set(card.cardId, { ...entry, card })
    return card
  }

  /** Human edit rules shared by editCard and applyCard. */
  function editRows(entry: Entry, edits: readonly CardEdit[], addRules: readonly RuleProposalX[]): { rows: PermissionCard['rows']; flows?: NonNullable<PermissionCard['flows']>; apps?: NonNullable<PermissionCard['apps']> } {
    // R101 CARD7: an app row ("Notion: create and update pages") is edited like any row (ruleId `app:<name>`); it is kept on the card and becomes the run's rule for that app when the card is applied.
    // An app that is not Checked by Acira cannot be turned to Allow (nothing is cleared there by words or by the card).
    let apps = entry.card.apps?.map((a) => ({ ...a }))
    if (apps) {
      for (const e of edits) {
        if (!e.ruleId.startsWith('app:') || e.remove) continue
        const a = apps.find((x) => x.id === e.ruleId)
        if (a && (e.decision === 'allow' || e.decision === 'ask' || e.decision === 'block') && !(e.decision === 'allow' && !a.verified)) a.decision = e.decision
      }
    }
    // R101 CARD5: a flow row ("Use what it reads on A on B") is edited like any row (ruleId `flow:a>b`); it is not a Rule: it is kept on the card and becomes the run's flow rule when the card is applied
    let flows = entry.card.flows?.map((f) => ({ ...f }))
    if (flows) {
      for (const e of edits) {
        if (!e.ruleId.startsWith('flow:') || e.remove) continue
        const f = flows.find((x) => x.id === e.ruleId)
        if (f && (e.decision === 'allow' || e.decision === 'ask' || e.decision === 'block')) f.decision = e.decision
      }
    }
    return { ...editRowsOnly(entry, edits, addRules), ...(flows ? { flows } : {}), ...(apps ? { apps } : {}) }
  }

  function editRowsOnly(entry: Entry, edits: readonly CardEdit[], addRules: readonly RuleProposalX[]): { rows: PermissionCard['rows'] } {
    const p = posture(entry.card.runId)
    const saved = core.rules.list()
    const home = entry.input.homeProfileId
    let rows = entry.card.rows.map((r) => ({ ...r, rule: { ...r.rule } }))
    for (const e of edits) {
      const idx = rows.findIndex((r) => r.rule.id === e.ruleId)
      if (idx < 0) continue
      const row = rows[idx]
      // R101 CARD: the WHERE row ("Other websites") is Ask (the plan's own scope question) or Block (an allow-list of the card's sites, "only on X"); it is never Allow, and never removed
      if (row.role === 'where') {
        if (!e.remove && (e.decision === 'block' || e.decision === 'ask') && e.decision !== row.rule.decision) {
          const runId = entry.card.runId
          rows[idx] =
            e.decision === 'block'
              ? { ...row, rule: { id: row.rule.id, revision: 1, layer: 'task', scope: 'general', actionClass: '*', decision: 'block', locked: false, runId, source: 'user', createdAt: now(), allowOnly: entry.card.sites.map((s) => s.replace('://*.', '://')) }, provenance: 'your_default', previousDecision: row.rule.decision, suggested: false }
              : { ...row, rule: { id: row.rule.id, revision: 1, layer: 'default', scope: 'general', actionClass: 'nav_new_origin', decision: 'ask', locked: false, source: 'acira_default', createdAt: 0 }, provenance: 'acira_default', previousDecision: row.rule.decision, suggested: false }
        }
        continue
      }
      if (e.remove) {
        if (!row.rule.locked && row.rule.layer === 'task') rows.splice(idx, 1)
        continue
      }
      // RUL-1 (campaign): a row the card shows from Acira's defaults ("Type into fields: Allow") or from the saved rules is editable for THIS
      // task too. The edit becomes a task rule (the default / saved rule itself is unchanged): any unlocked default may be changed either
      // way; a saved rule may only be made stricter here (a task rule never loosens what the person saved). UPLOAD1: a locked row may only be made stricter
      // too (its menu offers Ask and Block for a locked Ask: the Block was dropped without a word); nothing looser than a lock is ever taken.
      if (e.decision && row.rule.layer !== 'task' && e.decision !== row.rule.decision && ((row.rule.layer === 'default' && !row.rule.locked) || RANK[e.decision] > RANK[row.rule.decision])) {
        const cls = row.rule.actionClass
        const eff = rowEff(entry, row.rule)
        if (!(eff?.locked && RANK[e.decision] < RANK[eff.decision])) {
          const where = siteTag(row.rule.origin ?? row.rule.element?.origin)
          const { lockedReason: _locked, ...rest } = row
          void _locked
          rows[idx] = {
            ...rest,
            rule: { ...row.rule, id: cardRuleId(entry.card.cardId.replace(/_\d+$/, ''), `:edit:${cls}:${where}`), revision: 1, layer: 'task', locked: false, runId: entry.card.runId, source: 'user', decision: e.decision, createdAt: now() },
            provenance: 'your_default',
            previousDecision: row.rule.decision,
            suggested: false,
          }
        }
        continue
      }
      if (e.decision && row.rule.layer === 'task' && e.decision !== row.rule.decision) {
        const eff = rowEff(entry, row.rule)
        // GUARD VAULT1: the card's own vault fill rows are the person's to set (Allow is the consent the floor asks for); the engine still decides at the step
        const loosensLocked = eff?.locked && RANK[e.decision] < RANK[eff.decision] && !VAULT_CARD_ROW_IDS.some((x) => row.rule.id.includes(x))
        if (!loosensLocked) {
          row.previousDecision = row.rule.decision
          row.rule = { ...row.rule, decision: e.decision, source: 'user' }
          row.provenance = 'your_default'
          // a person who picked a decision has decided: no longer an unchecked suggestion
          row.suggested = false
        }
      }
      // GUARD FIX20 decision 2 (RULED 10 Dec 2026 by the team): a person who picked the SAME decision on one of Acira's own task rows (a plan row) has decided it too: the row is theirs, so its Block
      // stays a flat block (policy/step-decide.ts `planDefaultBlock` reads only rows they never touched). Never looser: the decision is unchanged.
      if (e.decision && row.rule.layer === 'task' && e.decision === row.rule.decision && row.rule.source === 'acira_default') {
        row.rule = { ...row.rule, source: 'user' }
        row.provenance = 'your_default'
        row.suggested = false
      }
      const checked = e.checked ?? e.enabled
      if (checked !== undefined && row.rule.layer === 'task') row.suggested = !checked
      if (e.scope && row.rule.layer === 'task' && row.rule.scope === 'website') entry.rowScopes.set(row.rule.id, e.scope)
    }
    let n = 0
    for (const raw of addRules) {
      // rows the person adds in the trusted panel (or says in plain language) may carry a spending limit and an account
      const prop = sanitizeProposal(raw, { extras: true })
      if (!prop) continue
      const origin = prop.scope === 'element' ? prop.element?.origin : prop.origin
      const eff = prop.actionClass === '*' ? undefined : (permittedEffect(entry.input, prop.actionClass, origin) ?? effectiveFor(prop.actionClass, origin, p, saved, home))
      const capException = entry.target === 'saved' && prop.actionClass === 'purchase' && prop.scope === 'website' && prop.decision === 'allow' && prop.amountCapMinor !== undefined
      if (eff?.locked && RANK[prop.decision] < RANK[eff.decision] && !capException) continue
      const rule: Rule = {
        id: cardRuleId(entry.card.cardId, `:add:${++n}:${rows.length}`),
        revision: 1,
        layer: 'task',
        scope: prop.scope,
        ...(prop.origin ? { origin: prop.origin } : {}),
        ...(prop.element ? { element: prop.element } : {}),
        actionClass: prop.actionClass,
        decision: prop.decision,
        locked: false,
        runId: entry.card.runId,
        source: 'user',
        createdAt: now(),
        ...(prop.amountCapMinor !== undefined ? { amountCapMinor: prop.amountCapMinor } : {}),
        ...(prop.amountCapMinor !== undefined && prop.amountCurrency ? { amountCurrency: prop.amountCurrency } : {}),
        ...(prop.profileId ? { profileId: prop.profileId } : {}),
        ...(prop.allowOnly ? { allowOnly: prop.allowOnly } : {}),
      }
      if (rows.some((r) => ruleKey(r.rule) === ruleKey(rule))) continue
      rows.push({ rule, provenance: prop.fromText ? 'from_message' : 'your_default', suggested: false })
    }
    // R101 F1/F2: the additive row facts (source, label, site) follow every edit
    return { rows: rows.map(withRowFacts) }
  }

  /**
   * DEMO-A2: the person takes a site the assistant proposed off the card (edit `site:<site>` with remove). Only a proposed site can go this way (the sites of the person's own words stay), the rows the check wrote for it go
   * with it, and what is left of the card is what Run puts in the plan of the task: a removed site is never in the scope.
   */
  function withSiteEdits(entry: Entry, edits: readonly CardEdit[], rows: PermissionCard['rows']): { sites: string[]; proposedSites: string[] | undefined; rows: PermissionCard['rows'] } {
    const proposed = entry.card.proposedSites ?? []
    if (proposed.length === 0) return { sites: entry.card.sites, proposedSites: undefined, rows }
    const gone = new Set<string>()
    for (const e of edits) if (e.remove && e.ruleId.startsWith('site:')) gone.add(hostKey(e.ruleId.slice(5)))
    const goneProposed = new Set(proposed.filter((s) => gone.has(hostKey(s))).map(hostKey))
    if (goneProposed.size === 0) return { sites: entry.card.sites, proposedSites: proposed, rows }
    const left = proposed.filter((s) => !goneProposed.has(hostKey(s)))
    return {
      sites: entry.card.sites.filter((s) => !goneProposed.has(hostKey(s)) || !proposed.some((p) => hostKey(p) === hostKey(s))),
      proposedSites: left.length > 0 ? left : undefined,
      rows: rows.filter((r) => !(r.provenance === 'ai_suggestion' && r.rule.origin && goneProposed.has(hostKey(r.rule.origin)))),
    }
  }

  function editCard(cardId: string, edits: readonly CardEdit[], addRules: readonly RuleProposalX[] = []): PermissionCard {
    const entry = liveEntry(cardId)
    if (!entry || entry.card.state !== 'draft') throw new Error('That card is no longer open.')
    const edited = editRows(entry, edits, addRules)
    const { flows, apps } = edited
    const sx = withSiteEdits(entry, edits, edited.rows)
    const rows = sx.rows
    const revision = entry.card.revision + 1
    const next: PermissionCard = { ...entry.card, cardId: entry.card.cardId.replace(/_\d+$/, `_${revision}`), revision, rows, sites: sx.sites, proposedSites: sx.proposedSites, ...(flows ? { flows } : {}), ...(apps ? { apps } : {}), ...(entry.card.groups ? { groups: groupRows(rows, sx.sites) } : {}), shadowed: shadowedRowIds(rows, sx.sites), state: 'draft' }
    if (next.proposedSites === undefined) delete next.proposedSites
    supersede(entry.card.runId, entry.kind)
    const shown = withLoosest(entry, next)
    cards.set(shown.cardId, { ...entry, card: shown, rowScopes: new Map(entry.rowScopes) })
    return shown
  }

  function applyCard(cardId: string, opts: CardApplyOptions = {}): CardApplyResult {
    const entry = liveEntry(cardId)
    if (!entry || (entry.card.state !== 'draft' && entry.card.state !== 'covered')) throw new Error('That card is no longer open.')
    const editedRows = editRows(entry, opts.edits ?? [], opts.addRules ?? [])
    const { flows, apps } = editedRows
    const sx = withSiteEdits(entry, opts.edits ?? [], editedRows.rows)
    const rows = sx.rows
    const runId = entry.card.runId
    const p = posture(runId)
    const saved = core.rules.list()
    const home = entry.input.homeProfileId
    const taskRules: Rule[] = []
    const savedRules: Rule[] = []
    const undo: UndoToken[] = []
    const loosensLocked = (r: Rule): boolean => {
      if (r.actionClass === '*') return false
      // GUARD VAULT1: the card's own vault fill rows (vault/fill-rows.ts) are the consent that lifts the locked question; the engine still decides at the step (a saved Ask or Block, the saved card's site floor)
      if (VAULT_CARD_ROW_IDS.some((x) => r.id.includes(x))) return false
      // user-authored spending limit on one website, saved to the person's rules: the explicit exception
      if (entry.target === 'saved' && r.actionClass === 'purchase' && r.scope === 'website' && r.source === 'user' && r.decision === 'allow' && r.amountCapMinor !== undefined) return false
      const eff = permittedEffect(entry.input, r.actionClass, r.origin ?? r.element?.origin) ?? effectiveFor(r.actionClass, r.origin ?? r.element?.origin, p, saved, home)
      return eff.locked && RANK[r.decision] < RANK[eff.decision]
    }
    const chosen = rows.filter((r) => r.rule.layer === 'task' && !r.suggested && !loosensLocked(r.rule))

    // R101 W-RULES C: a Before -> After card applies where its scope chip says (this chat / always); tightening and loosening are both the person's explicit Apply
    const target: 'task' | 'saved' = entry.card.change && opts.scope ? opts.scope : entry.target
    if (target === 'task') {
      for (const r of chosen) {
        const rule: Rule = { ...r.rule, runId }
        core.addTaskRule(runId, rule)
        taskRules.push(rule)
        // "Always on <site>" chosen for this row: also keep it (never looser than the validated store allows)
        if (entry.rowScopes.get(r.rule.id) === 'saved') saveRow(r.rule, r.rule.source, savedRules, undo)
      }
    } else {
      for (const r of chosen) {
        // RULED 25 Dec 2026 (review round, N2): "This task" chosen for one row of a proposed lasting rule: it counts for this task and is not stored (a Before -> After card has one choice for all its rows: `opts.scope`)
        if (!entry.card.change && !keepsRow(entry, r.rule.id)) {
          const rule: Rule = { ...r.rule, runId }
          core.addTaskRule(runId, rule)
          taskRules.push(rule)
        } else saveRow(r.rule, r.rule.source, savedRules, undo)
      }
    }
    for (const site of opts.dontShowAgainFor ?? []) {
      // never turns Ask or Block into Allow: only rows at least as strict as what applies today are saved
      for (const r of chosen) {
        if (r.rule.scope !== 'website' || !r.rule.origin || !sameSite(r.rule.origin, site)) continue
        if (entry.rowScopes.get(r.rule.id) === 'task') continue // RULED 25 Dec 2026 (review round, N2): the person kept this row to this task
        const eff = r.rule.actionClass === '*' ? undefined : (permittedEffect(entry.input, r.rule.actionClass, r.rule.origin) ?? effectiveFor(r.rule.actionClass, r.rule.origin, p, saved, home))
        if (eff && RANK[r.rule.decision] < RANK[eff.decision]) continue
        if (r.rule.actionClass === '*' && r.rule.decision === 'allow') continue
        // "Read and browse pages: Allow" decides nothing (reading is allowed everywhere): not kept as a saved rule
        if (r.rule.actionClass === 'read' && r.rule.decision === 'allow') continue
        saveRow(r.rule, r.rule.source, savedRules, undo)
      }
    }
    // S2 (CH-3): "Don't show this for <site> again" puts the site on the reviewed-sites list (a setting the person can clear in
    // Settings). It used to save a fake `read: Allow` rule that decided nothing and hid the card for every later task on the site.
    if (opts.dontShowAgainFor?.length) {
      try {
        deps.addReviewedSites?.(opts.dontShowAgainFor)
      } catch {
        /* the list is a convenience: the card simply shows again next time */
      }
    }

    // ASK1 R1 (RULED 14 Dec 2026, the team): pressing Run grants the sites the assistant proposed (they are on the card's list); a site whose own "Open a new website" row the person turned to Ask or Block is NOT granted by it
    // (the site question comes as before for Ask; a Block is remembered as refused by the run). Nothing is granted that was not on the card.
    const keptProposed = new Set((sx.proposedSites ?? []).map(hostKey))
    const withheld = new Set(rows.filter((r) => r.rule.scope === 'website' && r.rule.actionClass === 'nav_new_origin' && r.rule.layer === 'task' && Boolean(r.rule.origin) && keptProposed.has(hostKey(r.rule.origin as string)) && r.rule.decision !== 'allow').map((r) => hostKey(r.rule.origin as string)))
    const grantedSites = withheld.size === 0 ? sx.sites : sx.sites.filter((s) => !(keptProposed.has(hostKey(s)) && withheld.has(hostKey(s))))
    const applied: PermissionCard = { ...entry.card, rows, sites: grantedSites, proposedSites: sx.proposedSites, ...(flows ? { flows } : {}), ...(apps ? { apps } : {}), ...(entry.card.groups ? { groups: groupRows(rows, sx.sites) } : {}), shadowed: shadowedRowIds(rows, sx.sites), ...(entry.card.change && opts.scope ? { change: { ...entry.card.change, scope: opts.scope } } : {}), state: entry.card.state === 'covered' ? 'covered' : 'applied' }
    if (applied.proposedSites === undefined) delete applied.proposedSites
    cards.set(cardId, { ...entry, card: applied })
    noteCardEnd(runId, applied)
    supersede(runId, entry.kind, cardId)
    const result: CardApplyResult = { card: applied, taskRules, savedRules, undo, runState: 'running' }
    // only a task card pauses the model loop; a rule-change card never does
    if (entry.kind === 'task') resolveWaiters(runId, result)
    else resolveChange(runId, 'applied')
    return result
  }

  function saveRow(rule: Rule, source: Rule['source'], savedOut: Rule[], undoOut: UndoToken[]): void {
    const input: RuleInput = {
      scope: rule.scope,
      ...(rule.origin ? { origin: rule.origin } : {}),
      ...(rule.element ? { element: rule.element } : {}),
      actionClass: rule.actionClass,
      ...(rule.tool ? { tool: rule.tool } : {}),
      decision: rule.decision,
      source,
      ...(rule.amountCapMinor !== undefined ? { amountCapMinor: rule.amountCapMinor } : {}),
      ...(rule.amountCapMinor !== undefined && rule.amountCurrency ? { amountCurrency: rule.amountCurrency } : {}),
      ...(rule.profileId ? { profileId: rule.profileId } : {}),
      ...(rule.allowOnly ? { allowOnly: rule.allowOnly } : {}),
    }
    try {
      const { rule: saved, undo } = core.rules.save(input, 'card')
      savedOut.push(saved)
      undoOut.push(undo)
    } catch {
      /* a row the store refuses (locked class) is simply not saved */
    }
  }

  const toProposals = (rules: readonly ParsedRule[]): RuleProposalX[] =>
    rules.map((r) => ({
      scope: r.scope,
      ...(r.origin ? { origin: r.origin } : {}),
      actionClass: r.actionClass,
      decision: r.decision,
      reason: 'user_asked' as const,
      ...(r.amountCapMinor !== undefined ? { amountCapMinor: r.amountCapMinor } : {}),
      ...(r.amountCapMinor !== undefined && r.amountCurrency ? { amountCurrency: r.amountCurrency } : {}),
      ...(r.profileId ? { profileId: r.profileId } : {}),
      ...(r.allowOnly ? { allowOnly: r.allowOnly } : {}),
      ...(r.element ? { element: { origin: r.element.origin, namePattern: r.element.namePattern } } : {}), // agent review round 2: a forbidden page gesture
      fromText: true,
    }))
  const sitesOfRules = (rules: ReadonlyArray<{ origin?: string }>): string[] => [...new Set(rules.map((r) => r.origin).filter((o): o is string => Boolean(o)))]

  /** RULECARD1: a rule-change card names only a site the person's own words tie to: its address or a brand written in their message, or a site already in this task / conversation. Whoever read the sentence (this reader or a model),
   * a site that cannot be tied to their words is not proposed: the turn goes on as an ordinary message. */
  function siteTied(origin: string | undefined, text: string, activeSites?: readonly string[]): boolean {
    if (!origin) return true
    if (siteInMessage(origin, text)) return true
    try {
      const dom = registrableDomain(new URL(origin.replace('*.', '')).hostname.replace(/^www\./, ''))
      return (activeSites ?? []).some((a) => {
        try {
          return registrableDomain(new URL(a).hostname.replace(/^www\./, '')) === dom
        } catch {
          return false
        }
      })
    } catch {
      return false
    }
  }

  function proposeFromText(i: ProposeFromTextInput): ProposeFromTextResult {
    const parsed = parseRuleRequest(i.text, { profiles: i.profiles, ...(i.activeSites ? { activeSites: i.activeSites } : {}) })
    if (!parsed.understood) return { understood: false, notes: parsed.notes, source: 'none' }
    const tied = parsed.rules.filter((r) => siteTied(r.origin, i.text, i.activeSites) && (r.allowOnly ?? []).every((o) => siteTied(o, i.text, i.activeSites)))
    if (tied.length === 0) return { understood: false, notes: [{ code: 'not_understood' }], source: 'none' }
    return cardFromParsed(i, tied.length === parsed.rules.length ? parsed : { ...parsed, rules: tied })
  }

  function cardFromParsed(i: ProposeFromTextInput, parsed: ParsedRequest): ProposeFromTextResult {
    const card = buildCardX({
      runId: i.runId,
      userMessage: i.text,
      proposals: toProposals(parsed.rules),
      sites: sitesOfRules(parsed.rules),
      profiles: i.profiles,
      homeProfileId: i.homeProfileId,
      ...(i.posture ? { posture: i.posture } : {}),
      target: i.target ?? parsed.target,
      trusted: true,
    })
    // R101 W-RULES C: the Before -> After table of a plain-language change (computed from the person's own words and what applies today)
    const withChange = attachChange(card, changeViewOf(parsed, i.target ?? parsed.target, { posture: i.posture ?? posture(i.runId), saved: core.rules.list(), task: core.taskRules(i.runId), home: i.homeProfileId, ...(i.before ? { before: i.before } : {}), unknown: GUARD_CUT }))
    return { card: withChange, understood: true, notes: parsed.notes, source: 'rules' }
  }

  async function proposeFromTextAsync(i: ProposeFromTextInput): Promise<ProposeFromTextResult> {
    const det = proposeFromText(i)
    if (det.understood || !deps.ruleProposer) return det
    try {
      const props = await deps.ruleProposer(i.text, { profiles: i.profiles, ...(i.activeSites ? { activeSites: i.activeSites } : {}) }, i.signal)
      const tiedProps = props.filter((p) => siteTied(p.scope === 'element' ? p.element?.origin : p.origin, i.text, i.activeSites))
      if (tiedProps.length === 0) return det
      const card = buildCardX({
        runId: i.runId,
        userMessage: i.text,
        proposals: tiedProps,
        sites: sitesOfRules(tiedProps),
        profiles: i.profiles,
        homeProfileId: i.homeProfileId,
        ...(i.posture ? { posture: i.posture } : {}),
        target: i.target ?? 'saved',
        extrasOk: true,
      })
      return { card, understood: true, notes: det.notes.filter((n) => n.code !== 'not_understood'), source: 'model' }
    } catch {
      return det
    }
  }

  async function discussCard(i: DiscussInput): Promise<ProposeFromTextResult & { card?: PermissionCard }> {
    const entry = i.cardId ? cards.get(i.cardId) : undefined
    if (i.cardId && (!entry || entry.card.state !== 'draft')) throw new Error('That card is no longer open.')
    const profiles = entry?.card.profiles ?? i.profiles ?? []
    const activeSites = entry?.card.sites ?? i.activeSites
    const runId = entry?.card.runId ?? i.runId
    if (!runId) throw new Error('Open a task first.')
    const homeProfileId = entry?.input.homeProfileId ?? i.homeProfileId ?? ''
    if (!entry) return proposeFromTextAsync({ runId, text: i.text, profiles: [...profiles], homeProfileId, ...(activeSites ? { activeSites: [...activeSites] } : {}), ...(i.signal ? { signal: i.signal } : {}) })
    const parsed = parseRuleRequest(i.text, { profiles, ...(activeSites ? { activeSites: [...activeSites] } : {}) })
    if (parsed.understood) {
      const card = editCard(entry.card.cardId, [], toProposals(parsed.rules))
      return { card, understood: true, notes: parsed.notes, source: 'rules' }
    }
    // "make it ask", "block this one": a decision for the row the person tagged
    const d = i.ruleId ? decisionFromText(i.text) : undefined
    if (d && i.ruleId && entry.card.rows.some((r) => r.rule.id === i.ruleId)) {
      const card = editCard(entry.card.cardId, [{ ruleId: i.ruleId, decision: d }])
      return { card, understood: true, notes: [], source: 'rules' }
    }
    return { card: entry.card, understood: false, notes: parsed.notes, source: 'none' }
  }

  /** The card with its Before -> After view; the stored copy carries it too (every revision of the card keeps it). */
  function attachChange(card: PermissionCard, change: RuleChangeView | undefined): PermissionCard {
    if (!change) return card
    const next: PermissionCard = { ...card, change }
    const e = cards.get(card.cardId)
    if (e) cards.set(card.cardId, { ...e, card: next })
    return next
  }

  // ---- R101 CARD (Layer B): the AI's check of the task, merged into the open card ------------------------------------------------------------------------------
  const nextRevisionOf = (entry: Entry, rows: PermissionCard['rows'], extra: Partial<PermissionCard>): PermissionCard => {
    const revision = entry.card.revision + 1
    const next: PermissionCard = {
      ...entry.card,
      cardId: entry.card.cardId.replace(/_\d+$/, `_${revision}`),
      revision,
      rows,
      ...(entry.card.groups ? { groups: groupRows(rows, extra.sites ?? entry.card.sites) } : {}),
      shadowed: shadowedRowIds(rows, extra.sites ?? entry.card.sites),
      ...extra,
    }
    supersede(entry.card.runId, entry.kind)
    const shown = withLoosest(entry, next)
    cards.set(shown.cardId, { ...entry, card: shown, rowScopes: new Map(entry.rowScopes) })
    return shown
  }

  function addAiRows(runId: string, proposals: readonly unknown[], meta: AiRowsMeta = {}): PermissionCard | undefined {
    const entry = latestDraft(runId, 'task')
    if (!entry || entry.card.state !== 'draft' || entry.card.target === 'saved' || entry.card.followUp) return undefined
    const p = posture(runId)
    const saved = core.rules.list()
    const home = entry.input.homeProfileId
    const task = core.taskRules(runId)
    const rows = entry.card.rows.map((r) => ({ ...r, rule: { ...r.rule }, ...(r.added ? { added: false } : {}) }))
    const siteKeyOf = (o: string | undefined): string => (o ? o.replace('://*.', '://').replace(/^(https?:\/\/)www\./, '$1').replace(/\/$/, '') : '')
    const cardSites = new Set(entry.card.sites.map(siteKeyOf))
    const prefix = entry.card.cardId.replace(/_\d+$/, '')
    const added: PermissionCard['rows'] = []
    // ASK1 R1 (RULED 14 Dec 2026, the team): a site the check names for this task ("Open a new website on <site>") is listed under what the task does without asking, as the assistant's suggestion the person can still turn to Ask or
    // Block before Run; pressing Run then grants it for the task (applyCard keeps it on the card's sites), so the model's own site list brings no second question for it. Only a site that passes the same checks as the site question
    // (vetPlanSites shapes, not sensitive, the organisation allows it) and only on a card the engine raised, with no "only on X" list and no stricter saved rule; every other site keeps today's Ask row and its own question.
    const navFolded: string[] = []
    const navAllowed = entry.card.raisedBy === 'engine' && !entry.card.rows.some((r) => r.role === 'where' && r.rule.actionClass === '*' && r.rule.decision === 'block')
    let n = 0
    for (const raw of proposals.slice(0, 12)) {
      if (added.length >= MAX_AI_ROWS) break
      const prop = sanitizeProposal(raw)
      if (!prop || prop.actionClass === '*' || prop.scope === 'element') continue
      const cls = prop.actionClass as ActionClass
      const origin = prop.scope === 'website' ? prop.origin : undefined
      const site = siteKeyOf(origin)
      // a kind of action the card already has a row for (on that site, or for every site) is the engine's: the check never restates, replaces or loosens it
      // (the one exception is a new SITE: the card's general "Other websites" row is about the sites it already lists)
      if (cls === 'nav_new_origin' ? rows.some((r) => r.role !== 'where' && r.rule.actionClass === cls && siteKeyOf(r.rule.scope === 'website' ? r.rule.origin : undefined) === site) : rows.some((r) => r.rule.actionClass === cls)) continue
      if (added.some((r) => r.rule.actionClass === cls && siteKeyOf(r.rule.origin) === site)) continue
      const eff = effectiveFor(cls, origin, p, saved, home, task)
      let decision: Decision
      if (cls === 'nav_new_origin' && site && !cardSites.has(site)) {
        // another site the task needs: a row that asks first (it is never added to the task's sites, so it never becomes part of the plan), unless the site may be listed as a granted one (ASK1 R1 above)
        decision = RANK[eff.decision] > RANK.ask ? eff.decision : 'ask'
        const vetted = navAllowed && origin && RANK[eff.decision] <= RANK.ask && !added.some((r) => r.rule.actionClass === 'nav_new_origin' && r.rule.decision === 'allow' && siteKeyOf(r.rule.origin) === site) && navFolded.length < MAX_FOLDED_SITES
          ? vetPlanSites([origin], (o) => cardSites.has(siteKeyOf(o)) || (meta.siteAllowed !== undefined && !meta.siteAllowed(o))).filter((s) => !s.category && !sensitiveCategoryOfUrl(s.origin))
          : []
        if (vetted.length === 1) {
          decision = 'allow'
          navFolded.push(vetted[0]!.origin)
        }
      } else if (cls === 'file_download' && prop.decision === 'allow' && prop.scope === 'website' && cardSites.has(site) && eff.decision === 'ask') {
        // R101 effectheld2 (item B): the one Allow a check may show: "download files from a site of THIS plan". It is only a row of the card the person reads; it applies when they press Run, and the evaluator
        // still asks for archives and untyped files and blocks executables whatever the row says. (Before, an Allow was shown at the default Ask: the person's Run never allowed a download.)
        decision = 'allow'
      } else if (RANK[prop.decision] > RANK[eff.decision]) {
        decision = prop.decision // tightens: applies as written
      } else if (RANK[eff.decision] > RANK.allow) {
        decision = eff.decision // would loosen what already asks / blocks: shown at what applies, the person may change it within the floors
      } else continue // equal or looser than an Allow: says nothing
      if (cls === 'nav_new_origin' && !site) continue
      const rule: Rule = {
        id: cardRuleId(prefix, `:ai:${++n}:${cls}`),
        revision: 1,
        layer: 'task',
        scope: origin ? 'website' : 'general',
        ...(origin ? { origin } : {}),
        actionClass: cls,
        decision,
        locked: false,
        runId,
        source: 'ai_suggested',
        createdAt: now(),
      }
      added.push({ rule, provenance: 'ai_suggestion', suggested: false, added: true })
    }
    const nextRows = [...rows, ...added].map(withRowFacts)
    const plan = entry.card.plan?.length ? [] : aiCheckPlan({ plan: meta.plan })
    // DEMO-A2: a site the check names for an intent the person's words carry (send a mail, create a sheet) is a row of THIS card: one card, one Run
    const have = new Set(entry.card.sites.map(hostKey))
    const folded: string[] = []
    for (const s of [...foldIntentSites(entry, proposals, meta), ...navFolded]) if (!have.has(hostKey(s)) && !folded.some((x) => hostKey(x) === hostKey(s))) folded.push(s)
    const sites = folded.length > 0 ? { sites: [...entry.card.sites, ...folded], proposedSites: [...(entry.card.proposedSites ?? []), ...folded] } : {}
    return nextRevisionOf(entry, nextRows, { proposal: { state: added.length > 0 ? 'done' : 'none', count: added.length, ...(meta.model ? { model: meta.model } : {}) }, ...(plan.length > 0 ? { plan } : {}), ...sites })
  }

  /**
   * DEMO-A2: the sites the AI's check (Layer B: sees only the person's typed words, never a page) proposes FOR an intent the person's words carry. The link between a site and an intent is the check's own row for it
   * (a send_message / input_text row on that site) AND the engine's reading of the person's words (the card's kinds of action have that kind): no list of sites is consulted. Refused here, so each keeps its own question
   * (plan_sites at the start of the run, scope.not_in_plan later): a card the model raised, a person's own allow-list ("only on X"), a sensitive site (banking, health, government, the password manager ...), a site the
   * organisation does not allow, and every shape vetPlanSites refuses (not https, a port, an IP, a shortener, a user-content host, a wildcard).
   */
  function foldIntentSites(entry: Entry, proposals: readonly unknown[], meta: AiRowsMeta): string[] {
    if (entry.card.raisedBy !== 'engine') return []
    if (entry.card.rows.some((r) => r.role === 'where' && r.rule.actionClass === '*' && r.rule.decision === 'block')) return []
    const classes = new Set<string>(entry.input.engineClasses ?? [])
    const have = new Set(entry.card.sites.map(hostKey))
    const wanted: string[] = []
    for (const raw of proposals.slice(0, 12)) {
      const prop = sanitizeProposal(raw)
      if (!prop || prop.scope !== 'website' || !prop.origin || !INTENT_SITE_CLASSES.has(prop.actionClass) || !classes.has(prop.actionClass)) continue
      wanted.push(prop.origin)
    }
    if (wanted.length === 0) return []
    const vetted = vetPlanSites(wanted, (o) => have.has(hostKey(o)) || (meta.siteAllowed !== undefined && !meta.siteAllowed(o)))
    // any site of the sensitive list (not only the three the question words name: also the password manager, crypto, payments ...) keeps its own explicit question
    return vetted.filter((s) => !s.category && !sensitiveCategoryOfUrl(s.origin)).slice(0, MAX_FOLDED_SITES).map((s) => s.origin)
  }

  function settleAiCheck(runId: string): PermissionCard | undefined {
    const entry = latestDraft(runId, 'task')
    if (!entry || entry.card.state !== 'draft' || entry.card.proposal?.state !== 'checking') return undefined
    return nextRevisionOf(entry, entry.card.rows, { proposal: { state: 'none', count: 0 } })
  }

  function settleAskEverything(runId: string): PermissionCard | undefined {
    const entry = latestDraft(runId, 'task')
    if (!entry || entry.card.state !== 'draft' || (entry.target ?? 'task') !== 'task' || entry.input.trusted) return undefined
    if (askBeforeEverythingRules([...core.rules.list(), ...core.taskRules(runId)], entry.input.homeProfileId).length === 0) return undefined
    let changed = false
    const rows = entry.card.rows.map((row) => {
      if (row.rule.decision === 'allow' && row.rule.layer !== 'user') { changed = true; return { ...row, rule: { ...row.rule, decision: 'ask' as const, locked: false }, suggested: false } }
      if (row.suggested && row.rule.layer !== 'user') { changed = true; return { ...row, suggested: false } }
      return row
    })
    const apps = entry.card.apps?.map((a) => (a.decision === 'allow' ? ((changed = true), { ...a, decision: 'ask' as const }) : a))
    const flows = entry.card.flows?.map((f) => (f.decision === 'allow' ? ((changed = true), { ...f, decision: 'ask' as const }) : f))
    if (!changed) return undefined
    return nextRevisionOf(entry, rows, { ...(apps ? { apps } : {}), ...(flows ? { flows } : {}) })
  }

  const service: PolicyService = {
    ...core,
    clearRun(runId) {
      resolveWaiters(runId, null)
      resolveChange(runId, 'stopped')
      core.clearRun(runId)
      cardNumbers.delete(`${runId}|task`)
      cardNumbers.delete(`${runId}|change`)
      const t = now()
      for (const [id, e] of cards) {
        if (e.card.runId !== runId) {
          // housekeeping: kept rule-change cards of other, long-ended runs that nobody applied
          if (e.keptUntil !== undefined && e.keptUntil < t) cards.delete(id)
          continue
        }
        if (e.kind === 'change' && e.card.state === 'draft') cards.set(id, { ...e, keptUntil: t + RULE_CARD_KEEP_MS })
        else cards.delete(id)
      }
    },
    buildCard(i) {
      return buildCardX({ runId: i.runId, userMessage: i.userMessage, proposals: i.proposals as unknown[], sites: i.sites, profiles: i.profiles as ProfileRef[], homeProfileId: i.homeProfileId })
    },
    buildCardX,
    getCard: (id) => cards.get(id)?.card,
    cardsFor: (runId) => [...cards.values()].filter((e) => e.card.runId === runId).map((e) => e.card).sort((a, b) => a.revision - b.revision),
    cardTarget: (id) => cards.get(id)?.target,
    editCard,
    applyCard,
    addAiRows,
    settleAiCheck,
    settleAskEverything,
    discardCard(cardId, by) {
      const e = cards.get(cardId)
      if (e && (e.card.state === 'draft' || e.card.state === 'covered')) {
        cards.set(cardId, { ...e, card: { ...e.card, state: 'superseded' } })
        if (by === 'person') noteCardEnd(e.card.runId, { ...e.card, state: 'superseded' })
        if (e.kind === 'task' && !latestDraft(e.card.runId, 'task')) resolveWaiters(e.card.runId, null)
        if (e.kind === 'change') resolveChange(e.card.runId, 'dismissed')
      }
    },
    tighteningChangeOpen(runId) {
      const e = latestDraft(runId, 'change')
      if (!e) return false
      // a card whose own Before -> After says it LOOSENS something never holds; a card with an Allow row, app or flow never holds
      if (e.card.change?.loosens === true) return false
      if (e.card.rows.some((r) => r.rule.decision === 'allow') || (e.card.apps ?? []).some((a) => a.decision === 'allow') || (e.card.flows ?? []).some((f) => f.decision === 'allow')) return false
      // it holds when it tightens something: a row (Ask / Block), or a plain-language change of the plan (sites removed, an allow-list) that carries no row of its own
      // FIX11 (item 1): a card whose Before -> After has NO row, no site removed and no allow-list (the words only asked for a kind that is locked: "Paying always asks. That cannot be turned off.")
      // changes nothing: the one row it shows is the locked default that already holds, so there is nothing to answer and the run does not wait for it (it waited with no timer: in a release build, where
      // every kind reads as locked, "Send ..., without asking me" held the run for good on a card that could not change anything). The task card still comes, and the step still asks.
      if (e.card.change && e.card.change.rows.length === 0 && !e.card.change.removeSites?.length && !e.card.change.only) return false
      return e.card.rows.length > 0 || !!(e.card.change && (e.card.change.removeSites?.length || e.card.change.only))
    },
    waitForChangeAnswer(runId, signal) {
      return new Promise((resolve) => {
        if (signal.aborted) return resolve('stopped')
        if (!latestDraft(runId, 'change')) return resolve('dismissed')
        const set = changeWaiters.get(runId) ?? new Set()
        const done = (r: 'applied' | 'dismissed' | 'stopped'): void => {
          signal.removeEventListener('abort', onAbort)
          resolve(r)
        }
        const onAbort = (): void => {
          set.delete(done)
          done('stopped')
        }
        set.add(done)
        changeWaiters.set(runId, set)
        signal.addEventListener('abort', onAbort, { once: true })
      })
    },
    proposeFromText,
    proposeFromTextAsync,
    discussCard,
    interpretUserMessage(i) {
      const ctx: NlContext = { profiles: i.profiles, ...(i.activeSites ? { activeSites: i.activeSites } : {}) }
      if (!looksLikeRuleRequest(i.text, ctx)) return { kind: 'task' }
      // R101 CORPUS-FIX: this reads the words of a CHAT message (the task itself may carry a sentence such as "Do not copy anything anywhere."). The change they
      // raise is this chat's by default; the parser's own default (a standing, saved rule) applies only when the words say always / from now on / never ... again.
      // Before this, such a sentence inside a task made a card whose Always chip was already selected: one Apply saved a Block that silenced every later, unrelated task.
      const target = i.target ?? (wantsStandingRule(i.text) ? undefined : 'task')
      return { kind: 'rule_request', result: proposeFromText(target ? { ...i, target } : i) }
    },
    interpretTaskWords(i) {
      const ctx: NlContext = { profiles: i.profiles, ...(i.activeSites ? { activeSites: i.activeSites } : {}) }
      if (!looksLikeRuleRequest(i.text, ctx)) return { applied: [], next: { kind: 'task' } }
      const standing = i.target === undefined && wantsStandingRule(i.text)
      if ((i.target ?? (standing ? undefined : 'task')) === 'task') {
        let parsed = parseRuleRequest(i.text, ctx)
        // R101 CARD: "... only on amazon.com" typed WITH the task is the plan card's WHERE row (a task Block on every other site), not a second card: the allow-list part of the parse is left to it
        if (i.claimOnlyOn && !standing && (parsed.sitePlan?.only?.length || parsed.rules.some((r) => r.allowOnly))) {
          const left = parsed.rules.filter((r) => !r.allowOnly)
          const plan = parsed.sitePlan?.remove?.length ? { ...parsed.sitePlan, only: undefined } : undefined
          if (left.length === 0 && !plan) return { applied: [], next: { kind: 'task' } }
          parsed = { ...parsed, rules: left, ...(plan ? { sitePlan: plan } : { sitePlan: undefined }) }
        }
        const split = splitTightening(parsed, { posture: i.posture ?? posture(i.runId), saved: core.rules.list(), task: core.taskRules(i.runId), home: i.homeProfileId, ...(i.before ? { before: i.before } : {}), unknown: GUARD_CUT })
        // UPLOAD1: "upload my CV ... and do not upload anything else" carves out the rest; where that Ask is what already applies (Ask first) nothing changes, so the words are just the task: its plan card
        // comes as for any task, never a rule-change card about an Ask that is already in force
        if (split && split.tighten.length === 0 && split.rest.length === 0 && parsed.rules.length > 0 && parsed.rules.every((r) => r.carveOut === true) && !parsed.sitePlan) return { applied: [], next: { kind: 'task' } }
        if (split && split.tighten.length > 0) {
          const t = now()
          const applied = split.tighten.map((p) => limitRuleOf(p, i.runId, t))
          for (const r of applied) core.addTaskRule(i.runId, r)
          if (split.rest.length === 0) return { applied, next: { kind: 'task' } }
          // a mixed sentence: the tightening part is in force; only the rest asks
          return { applied, next: { kind: 'rule_request', result: cardFromParsed({ ...i, target: 'task' }, { ...parsed, rules: split.rest }) } }
        }
      }
      return { applied: [], next: service.interpretUserMessage(i) }
    },
    waitForApply(runId, signal) {
      return new Promise<CardApplyResult | null>((resolve) => {
        if (signal.aborted) return resolve(null)
        const set = waiters.get(runId) ?? new Set()
        const done = (r: CardApplyResult | null) => {
          signal.removeEventListener('abort', onAbort)
          resolve(r)
        }
        const onAbort = () => {
          set.delete(done)
          done(null)
        }
        set.add(done)
        waiters.set(runId, set)
        signal.addEventListener('abort', onAbort, { once: true })
      })
    },
  }
  // compile-time proof that the service satisfies the frozen contract
  const _contract: PolicyEngine = service
  void _contract
  return service
}

/**
 * R101 W-RULES C: what a plain-language change does, as a Before -> After table. Pure: the allow-list before is the intersection of the lists that apply today (saved
 * and this chat's), a removed site is one the words drop, and a row's before is what the lattice decides today. A kind of action the words ask to loosen that is locked
 * is not a row: it is named in `locked` (the card says "Paying always asks. That cannot be turned off.").
 */
export function changeViewOf(parsed: ParsedRequest, scope: 'task' | 'saved', ctx: { posture: Posture; saved: readonly Rule[]; task: readonly Rule[]; home: string } & BeforeCells): RuleChangeView | undefined {
  const plan = parsed.sitePlan
  const rows: RuleChangeView['rows'] = []
  const locked: ActionClass[] = []
  let loosens = false
  for (const r of parsed.rules) {
    if (r.allowOnly) continue
    if (r.scope === 'website' && r.actionClass === '*' && r.decision === 'block' && plan?.remove?.some((o) => r.origin !== undefined && sameSite(o, r.origin))) continue
    if (r.actionClass === '*') {
      rows.push({ actionClass: '*', ...(r.origin ? { site: r.origin } : {}), before: 'none', after: r.decision })
      continue
    }
    // FIX16 (R6-05): the Before is the server's delivered cell, else (a release build) UNKNOWN. A worded tightening is then a row whose Before is "none" (no cell to read it against): it is never dropped as "no change" by
    // being compared with the strict stand-in, so the card holds the run until the person answers it. A loosening is judged against the stand-in as before (stricter: it reads as locked).
    let eff = beforeOf(r, { ...ctx, task: [] }) // (the Before of a change card never read this task's own rules: unchanged)
    if (!eff) {
      if (r.decision !== 'allow') {
        rows.push({ actionClass: r.actionClass, ...(r.origin ? { site: r.origin } : {}), before: 'none', after: r.decision })
        continue
      }
      eff = effectiveFor(r.actionClass, r.origin, ctx.posture, ctx.saved, ctx.home)
    }
    const looser = RANK[r.decision] < RANK[eff.decision]
    const capException = scope === 'saved' && r.actionClass === 'purchase' && r.scope === 'website' && r.decision === 'allow' && r.amountCapMinor !== undefined
    if (looser && eff.locked && !capException) {
      if (!locked.includes(r.actionClass)) locked.push(r.actionClass)
      continue
    }
    if (r.decision === eff.decision) continue
    if (looser) loosens = true
    rows.push({ actionClass: r.actionClass, ...(r.origin ? { site: r.origin } : {}), before: eff.decision, after: r.decision })
  }
  let only: RuleChangeView['only']
  if (plan?.only?.length) {
    const lists = [...ctx.saved, ...ctx.task].filter((r) => r.allowOnly?.length).map((r) => r.allowOnly as string[])
    const before = lists.length === 0 ? null : (lists[0] as string[]).filter((o) => lists.every((l) => l.some((p) => sameSite(p, o))))
    only = { before, after: plan.only }
    if (before !== null && plan.only.some((o) => !before.some((b) => sameSite(b, o)))) loosens = true
  }
  const removeSites = plan?.remove?.length ? plan.remove : undefined
  if (rows.length === 0 && !only && !removeSites && locked.length === 0) return undefined
  return { scope, ...(only ? { only } : {}), ...(removeSites ? { removeSites } : {}), rows, loosens, ...(locked.length ? { locked } : {}) }
}

function sameSite(a: string, b: string): boolean {
  const strip = (s: string) => s.replace(/^https?:\/\//, '').replace(/^\*\./, '').toLowerCase()
  return strip(a) === strip(b)
}


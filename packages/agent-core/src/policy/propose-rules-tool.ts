// SPDX-License-Identifier: AGPL-3.0-only
// Meta tool `propose_task_rules` (effect read; registered with R). For a task that may change something the agent's first
// act is to propose rules. The proposal is UNTRUSTED input: the deterministic engine normalizes it (floors clamped, saved
// rules merged, provenance per row) and the trusted panel shows the card. Nothing runs before the person presses Run;
// `target:'saved'` produces a "Save to my rules" card. The model learns only whether the card was shown/applied: it never
// sees row text, rule ids, or the person's edits beyond the count of rules applied.

import { z } from 'zod'
import type { AciraTool, ActionFacts, PermissionCard, Posture, ProfileRef, ToolResult } from '../contracts'
import { effectiveFor, sanitizeProposal } from './card'
import type { TaskPlan } from './task-kind'
import { TIER_OF } from './classify'
import { REQUEST_CLEARABLE } from './intent'
import type { CardApplyResult, PolicyService } from './policy-engine'
import { classInEnvelope, type ReviewedEnvelope, siteInEnvelope } from './review-prefs'
import { KNOWN_CLASSES, normalizeRuleOrigin } from './rules-service'
import { cardRuleId } from './rule-ids' // FIX9: an opaque, wire-safe rule id

export interface RunPolicyContext {
  posture: Posture
  /** The user's latest task message (trusted). */
  userMessage: string
  profiles: ProfileRef[]
  homeProfileId: string
  /** S2 (NG-9): rules reviewed earlier in this chat that this follow-up turn carries (absent once a card was answered in this turn). */
  carried?: ReviewedEnvelope
  /** P1 (B15): the run has read page text. A plan the model writes after that is not shown as "the plan" (it may carry a step a page planted). */
  readPages?: boolean
  /** The run met instruction-shaped page text (Careful). */
  suspicious?: boolean
  /** RA-2: the engine read the person's words as READING or chat (policy/intent.ts) and the person did not ask for a card: a task card is for a task that ACTS. */
  readingOnly?: boolean
  /** RULED 25 Dec 2026 (review round, finding 1): a run the clock started: nobody can answer a card, and its plan was settled when it started. */
  nobodyToAsk?: boolean
  /** UPLOAD1: the task permit's cells (site label -> kind -> verdict, '*' = everywhere), read by every card of the run (a card the model raises too): an edit is judged against the server's verdict, not a release build's strict stand-in. */
  permitted?: Readonly<Record<string, Readonly<Record<string, { decision: string; locked: boolean }>>>>
}

type Proposal = { scope: 'general' | 'website' | 'element'; origin?: string; element?: { origin: string }; actionClass: string }

/**
 * S2 (NG-9): the part of a follow-up's proposal that goes beyond what the person reviewed earlier in the chat (new sites, new kinds of
 * risky action). Undefined when nothing does: the carried rules apply silently.
 */
export function beyondReviewed<P extends Proposal>(env: ReviewedEnvelope, sites: readonly string[], rules: readonly P[]): { sites: string[]; rules: P[] } | undefined {
  const norm = (s: string | undefined): string | undefined => {
    const o = s ? normalizeRuleOrigin(s) : undefined
    return o && o !== '*' && !o.startsWith('mcp:') ? o.replace('://*.', '://') : undefined
  }
  const newSites = sites.map(norm).filter((s): s is string => Boolean(s) && !siteInEnvelope(env, s as string))
  const newRules = rules.filter((p) => {
    const site = norm(p.origin ?? p.element?.origin)
    if (site && !siteInEnvelope(env, site)) return true
    const tier = (TIER_OF as Record<string, number | undefined>)[p.actionClass]
    if (tier !== undefined && tier < 2) return false
    return !classInEnvelope(env, p.actionClass)
  })
  if (newSites.length === 0 && newRules.length === 0) return undefined
  const ruleSites = newRules.map((p) => norm(p.origin ?? p.element?.origin)).filter((s): s is string => Boolean(s))
  const cardSites = [...new Set(newSites.length ? newSites : ruleSites.length ? ruleSites : sites.map(norm).filter((s): s is string => Boolean(s)))]
  return { sites: cardSites, rules: newRules }
}

// Text only (Q-AG, campaign final2 RS-10): after "covered" the model took a snapshot and answered without the search click that had been refused with
// rules_needed. Both notes now say to repeat that action first. No decision changes: the repeated action goes through the gate like any other.
export const CARRIED_NOTE = 'The rules the person reviewed earlier in this chat already cover this task. If an action was refused because rules were needed, repeat that exact action now, then continue with the task; Acira asks again if you go beyond them.'
export const SAVED_COVERED_NOTE = "The person's saved rules already cover this task. If an action was refused because rules were needed, repeat that exact action now, then continue with the task."
/** SEC-REAL-1: no task card under the person's posture (the model proposed one anyway). */
export const POSTURE_ACT_FREELY_NOTE = 'The person chose to let Acira act without a rules card for this chat. Continue with the task; Acira still asks before any locked action (paying, deleting, sending, passwords).'
export const POSTURE_READ_ONLY_NOTE = 'This chat is read only: nothing on a page can be changed, so no rules are needed. Answer from reading only; tell the person what they would need to do themselves.'
/** RA-2: the engine read the request as reading (or chat): no rules card is shown for it, and the model is told so in Acira's own words. A step that acts later is decided at that step. */
export const READING_ONLY_NOTE = 'This task only reads, so no rules card is needed. Continue with the task. If you later need to change something on a page (click a button that submits or sends, fill and send a form, buy, delete), Acira asks at that step.'
/** R101 F1: the model proposes after the person already answered the card Acira raised for this task. */
/** ASK2: the person answered the small card the runtime showed for the sites the model named. */
export const RULE_CHANGE_NOTES = {
  allowed: 'The person allowed these sites on the card Acira showed. Continue with the task.',
  kept: 'Blocked by a rule the person set for this chat: a card was shown and they kept it blocked. Do not ask again in this run and do not work around it. Continue without these sites, or tell them briefly what you could not do.',
  open: 'Blocked by a rule the person set for this chat: a card was shown and was not answered. Do not ask again in this run and do not work around it. Continue without these sites, or tell them briefly what you could not do.',
} as const
/** RULED 25 Dec 2026 (review round, finding 1): the model proposed rules in a run nobody watches: no card is shown, every step is judged on its own. */
export const UNATTENDED_PLAN_NOTE = 'This run was started by its schedule and nobody is there to answer a rules card, so none is shown. Go on with the task now: Acira checks every step on its own, and it stops the run by itself at a step that needs the person.'
export const ENGINE_COVERED_NOTE ='The person already reviewed the rules for this task on the card Acira showed. Continue with the task; Acira asks again if you go beyond them.'

/**
 * R101 F1: marks a call made by the runtime itself (the card raised from the person's words before the first step, or from a pending
 * write). A symbol key: it can never come from the model's JSON arguments.
 */
export const ENGINE_RAISE = Symbol.for('acira.r101.engineRaise')
export interface EngineRaise {
  /** Kinds of risky action from the person's words (policy/intent.ts) or from the pending action. */
  classes: readonly string[]
  when: 'pre_run' | 'pending_action'
  /** R101 NOFAT: what the person's own typed request names outright (policy/intent.ts requestedClearance): the kinds of unlocked-Ask action and the sites. Only a pre-run engine card carries it. */
  requested?: { classes: readonly string[]; sites: readonly string[]; pairs?: ReadonlyArray<{ site: string; classes: readonly string[] }>; permitted?: Readonly<Record<string, Readonly<Record<string, { decision: string; locked: boolean }>>>> }
  /** R101 CARD (Layer A): the plan of the task the engine read from the person's own words (policy/task-kind.ts). Only a pre-run engine card carries it. */
  plan?: TaskPlan
  /** R101 CARD (Layer B): the AI's check of the task runs next to this card; the card says so ("Checking what else this task needs...") until it is done. */
  checking?: boolean
  /** R101 CARD7: the connected apps the person's own words name (their rows of the plan card). */
  apps?: readonly import('../mcp/tool-family').ConnectedApp[]
  /** SEAM4: the permit's answer to "the card's unlocked default rows start as Allow" (decided from typed flags of the words); absent = the card reads the words itself */
  noAsk?: boolean
  /** SEAM4: the task permit FAILED (no valid answer): nothing reviewed earlier in the chat skips this card, and the card starts no row as Allow */
  strict?: boolean
  /** PLAN-FIRST: a pre-run card of a task that only reads (the card says where it will go and that it only reads) */
  reading?: boolean
}

export interface ProposeTaskRulesDeps {
  service: PolicyService
  runContext(runId: string): RunPolicyContext | undefined
  /** R: emit RunEvent 'card' and move the run to `awaiting_rules` when state is 'draft'. */
  emitCard(card: PermissionCard, meta: { target: 'task' | 'saved'; runId: string }): void
  /** R: `rt.setAwaitingRules(runId, waiting)`: the run shows `awaiting_rules` while the card is open. */
  setAwaitingRules?(runId: string, waiting: boolean): void
  /** R: `rt.markCardApplied(runId)`: lifts the "call propose_task_rules first" gate once the card was answered or covered. */
  markCardApplied?(runId: string): void
  /** Item 6: R keeps the model's short plan so every revision of the card shows it (the person may edit it). */
  setPlan?(runId: string, plan: string[]): void
  /** R101 CARD11 (B): the sites the model's proposal names that the engine's card does not have: shown to the person once (policy/plan-sites.ts), at the start of the run only. */
  offerSites?(runId: string, sites: string[], signal: AbortSignal): Promise<unknown>
  /** ASK2: the model names sites a limit of the person's own stops: the runtime shows ONE small card for that rule (never the model's words). Optional: a host without it leaves the old answer. */
  offerRuleChange?(runId: string, sites: string[], signal: AbortSignal): Promise<'allowed' | 'kept' | 'open' | 'none'>
  /** Item 6: what the person answered on the card besides the rules (their edited plan, "run on the first 3 first"); read once, after Run. */
  takeAnswer?(runId: string): { plan?: string[]; sample?: { items: number; first: number; noun?: string } }
  /**
   * Override how the tool waits for the person. By default it waits on `service.waitForApply` (resolved by `card.apply`,
   * or null on Stop / close), so the model loop is paused until the person presses Run.
   */
  awaitApply?(card: PermissionCard, signal: AbortSignal): Promise<CardApplyResult | null>
  /** false: return right after the card is shown; the run is resumed by R from `card.apply` (then call setAwaitingRules(false) there). */
  waitForUser?: boolean
  /** S2 (NG-6): how long the card waits for the person (ms; default 30 min; 0 = no limit). */
  waitExpiryMs?: () => number
  /** S2 (NG-6): the card was not answered in time: R stops the task (frees its slot) and offers "Ask again" in the chat. */
  onWaitExpired?(runId: string, waitedMs: number): void
}

/** S2 (NG-6): default lifetime of an unanswered permission card. */
export const CARD_WAIT_EXPIRY_MS = 30 * 60 * 1000

/**
 * DEMO-A (26 Nov, real run): the model proposed rows with the class words "write" and "send". Those are not Acira's words, the card builder dropped them without a sound, and what was left read as "only reads".
 * The kinds of action Acira knows are listed to the model in the schema; a word it does not know is mapped here (a small, closed table: what a model calls the same thing) or reported back with the valid
 * words, never dropped silently. The mapped class goes through exactly the same checks as a class the model named correctly (floors clamped, rows looser than the default shown only as suggestions).
 */
export const VALID_CLASS_WORDS = 'read, navigate, input_text, select, click, cart_add, submit_form, send_message, post_public, purchase, subscribe, transfer, delete, account_change, file_upload, file_download, credential_entry'
const CLASS_WORD_TABLE: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['input_text', ['write', 'writes', 'edit', 'type', 'typing', 'fill', 'enter', 'create', 'update', 'modify', 'add', 'insert', 'append', 'input', 'text', 'text_entry', 'write_text', 'type_text', 'fill_form', 'edit_content', 'create_content', 'create_document', 'write_document', 'create_file']],
  ['send_message', ['send', 'sends', 'email', 'e_mail', 'mail', 'reply', 'message', 'dm', 'forward', 'send_email', 'send_mail', 'send_e_mail', 'sendmessage', 'send_msg', 'compose_send']],
  ['post_public', ['post', 'publish', 'tweet', 'comment', 'share', 'public_post']],
  ['delete', ['remove', 'trash', 'erase', 'archive', 'cancel', 'destroy']],
  ['purchase', ['buy', 'pay', 'payment', 'checkout', 'order', 'pay_or_buy']],
  ['submit_form', ['submit', 'form', 'book', 'register', 'apply', 'save', 'form_submit']],
  ['file_upload', ['upload', 'attach']],
  ['file_download', ['download']],
  ['credential_entry', ['login', 'log_in', 'signin', 'sign_in', 'password', 'credentials', 'sign_up', 'signup']],
  ['cart_add', ['add_to_cart', 'cart', 'basket', 'add_to_basket']],
  ['account_change', ['account', 'settings', 'change_settings', 'account_settings']],
  ['transfer', ['wire', 'send_money', 'transfer_money', 'pay_out']],
  ['navigate', ['open', 'visit', 'browse', 'view', 'go', 'search', 'goto', 'go_to', 'open_page', 'scroll']],
  ['click', ['press', 'tap']],
]
const CLASS_WORD_MAP: ReadonlyMap<string, string> = new Map(CLASS_WORD_TABLE.flatMap(([cls, words]) => words.map((w) => [w, cls] as const)))
/** Kinds of action that CHANGE something (a row that allows or asks for one of these is not the proposal of a reading task). */
// CARD2 (RULED 11 Dec 2026 by the founder: a run with no accepted card may only read and search; its first acting step shows one card): the model's plan raises the card in a reading run in any language, by the KINDS it
// proposes, not by the words of the task: every kind of step that is not reading, going somewhere, an ordinary click, a page-offered choice or a connector read.
// SIMPLE1 (RULED 11 Dec 2026 by the founder: a plain search needs no card; real run g3-search: the plan "type into the search box, ask before submitting" showed the card): `input_text` and `submit_form` are NOT in this
// list. They are the two kinds a SEARCH itself consists of (the query typed, the search pressed) and a plan cannot say which box. They are decided where the page shows it, at the step: typing into a control that
// is not a search box, and every submit, still show the one card before the step runs (policy/cutoff.ts, the tier test in the dispatcher). A proposal row of these kinds is never applied while the card is silent.
const ACTING_CLASSES: ReadonlySet<string> = new Set([
  'cart_add', 'send_message', 'post_public', 'purchase', 'subscribe', 'transfer', 'delete', 'account_change', 'file_upload', 'credential_entry',
  'payment_entry', 'credential_fill', 'mail_code_fill', 'card_fill', 'account_switch', 'oauth_consent', 'legal_assent', 'dialog_accept', 'file_download', 'connector_write',
])

export interface WordFix {
  rules: unknown[]
  mapped: Array<{ from: string; to: string }>
  unknown: string[]
}
/** Maps the class word of every row the model proposed to a class Acira knows; reports the ones it could not. A row with a known class is returned untouched. */
export function normalizeProposalWords(rules: readonly unknown[]): WordFix {
  const mapped: WordFix['mapped'] = []
  const unknown: string[] = []
  const out = rules.map((r) => {
    if (!r || typeof r !== 'object') return r
    const word = (r as { actionClass?: unknown }).actionClass
    if (typeof word !== 'string' || KNOWN_CLASSES.has(word)) return r
    const key = word.trim().toLowerCase().replace(/[\s-]+/g, '_').replace(/[^a-z_]/g, '')
    const cls = CLASS_WORD_MAP.get(key)
    if (cls && KNOWN_CLASSES.has(cls)) {
      mapped.push({ from: word.slice(0, 40), to: cls })
      return { ...(r as object), actionClass: cls }
    }
    unknown.push(word.slice(0, 40))
    return r
  })
  return { rules: out, mapped, unknown }
}
/** The sentence the model reads when some of its class words were not Acira's (the valid words, so the next proposal is right). Empty when every word was known. */
export function unknownWordsNote(unknown: readonly string[]): string {
  if (unknown.length === 0) return ''
  return ' Some rows used kinds of action Acira does not know (' + [...new Set(unknown)].map((w) => '"' + w + '"').join(', ') + ') and were not used. The kinds Acira knows: ' + VALID_CLASS_WORDS + '.'
}
/** Does the proposal (class words already mapped) ask Acira to CHANGE something: an Allow / Ask row for a kind of action that writes, sends, buys, deletes ... (a Block row only tightens). */
export function proposesActing(rules: readonly unknown[]): boolean {
  return rules.some((r) => {
    if (!r || typeof r !== 'object') return false
    const o = r as { actionClass?: unknown; decision?: unknown }
    return typeof o.actionClass === 'string' && ACTING_CLASSES.has(o.actionClass) && (o.decision === 'allow' || o.decision === 'ask')
  })
}


const element = z
  .object({
    origin: z.string().max(200),
    role: z.string().max(40).optional(),
    namePattern: z.string().max(120).optional(),
    urlPattern: z.string().max(200).optional(),
  })
  .strict()

const proposal = z
  .object({
    scope: z.enum(['general', 'website', 'element']),
    origin: z.string().max(200).optional(),
    element: element.optional(),
    actionClass: z.string().max(40).describe('One of: ' + VALID_CLASS_WORDS + '.'),
    decision: z.enum(['allow', 'ask', 'block']),
    reason: z.enum(['user_asked', 'task_needs', 'safety']),
  })
  .strict()

export const proposeTaskRulesSchema = z
  .object({
    sites: z.array(z.string().max(200)).max(8).describe('Websites this task will use, e.g. "bluebottle.com".'),
    rules: z.array(proposal).max(12).describe('Rules you suggest for this task. Acira decides what is shown; rows looser than the default are only suggestions.'),
    target: z.enum(['task', 'saved']).default('task').describe('"task" for this task only; "saved" only when the user asked to change their saved rules.'),
    summary: z.string().max(280).optional().describe('Not shown to the user.'),
    plan: z
      .array(z.string().min(1).max(200))
      .max(6)
      .optional()
      .describe('Your short plan for this task: 3 to 6 one-line bullets in plain words (what you will do, in order). Shown to the person, who can edit it before pressing Run. Never put rules, ids or tool names in it.'),
  })
  .strict()

type Args = z.infer<typeof proposeTaskRulesSchema>

export const PROPOSE_TASK_RULES_DESCRIPTION =
  'Call this FIRST for any task that may change something (buy, send, post, submit, delete, upload, download, log in). Propose the rules this task needs: which sites, and Allow/Ask/Block per kind of action. Acira shows the person the rules and nothing runs until they press Run. Rows looser than the default are shown only as unchecked suggestions; passwords, card numbers, payments and deletes always ask or stay blocked. Skip it for read-only tasks (searching, reading, summarizing).'

/** What the model is told when the person pressed Run: the plan as they left it, and the "first items first" choice. Runtime text; the plan lines are the person's (edited) bullets. */
export function appliedNote(answer: { plan?: string[]; sample?: { items: number; first: number; noun?: string } } | undefined): string {
  let note = 'The person pressed Run. Continue with the task; Acira checks every action against the rules.'
  if (answer?.plan?.length) note += ` The plan the person approved (follow it): ${answer.plan.map((l, i) => `${i + 1}. ${l}`).join(' ')}`
  if (answer?.sample) {
    const noun = answer.sample.noun ?? 'items'
    note += ` The person chose to run on the first ${answer.sample.first} ${noun} first (of ${answer.sample.items}): do ONLY those ${answer.sample.first}, write down what you found for each, then call sample_checkpoint with how many you finished and wait for its answer before doing any of the rest.`
  }
  return note
}

export function createProposeTaskRulesTool(deps: ProposeTaskRulesDeps): AciraTool<Args, { state: string; cardId?: string; appliedRules?: number; note: string }> {
  /**
   * R101 F1: per run, what the engine put on a card (kinds of action from the person's words, sites) and, once the person answered it,
   * what they reviewed. Every later card of the run keeps the engine rows (a model proposal can only add or tighten); a model proposal
   * that stays inside what was reviewed shows no second card.
   */
  const engineByRun = new Map<string, { classes: Set<string>; sites: Set<string>; reviewed?: ReviewedEnvelope; requested?: NonNullable<EngineRaise['requested']>; plan?: TaskPlan; apps?: EngineRaise['apps']; noAsk?: boolean; strict?: boolean }>()
  const remember = (runId: string): { classes: Set<string>; sites: Set<string>; reviewed?: ReviewedEnvelope; requested?: NonNullable<EngineRaise['requested']>; plan?: TaskPlan; apps?: EngineRaise['apps']; noAsk?: boolean; strict?: boolean } => {
    let e = engineByRun.get(runId)
    if (!e) {
      e = { classes: new Set(), sites: new Set() }
      engineByRun.set(runId, e)
      // bounded: the oldest runs are forgotten first
      while (engineByRun.size > 200) engineByRun.delete(engineByRun.keys().next().value as string)
    }
    return e
  }
  /** REVIEW5 A4: runs of a reading task that already showed a model-raised card (bounded). */
  const readingCardShown = new Set<string>()
  type TightenRow = { scope: string; origin?: string; decision: string; actionClass: string }
  /**
   * R101 CARD: the rows of a model's proposal that TIGHTEN (an Ask where the step would run, a Block where it is not blocked yet) become task rules of this run, with no card. An Allow row, a row that
   * changes nothing, a row for every kind of action and a row for one control are never applied here.
   */
  const applyTightening = (runId: string, rc: RunPolicyContext, rows: readonly TightenRow[], already?: ReadonlySet<string>): void => {
    let m = 0
    for (const p of rows) {
      if ((p.scope !== 'website' && p.scope !== 'general') || p.actionClass === '*' || (p.decision !== 'ask' && p.decision !== 'block')) continue
      if (p.scope === 'website' && (!p.origin || p.origin === '*' || p.origin.startsWith('mcp:'))) continue
      if (already?.has(`${p.scope}|${p.origin}|${p.actionClass}|${p.decision}`)) continue
      const eff = effectiveFor(p.actionClass as never, p.scope === 'website' ? p.origin : undefined, rc.posture, deps.service.rules.list(), rc.homeProfileId, deps.service.taskRules(runId))
      if (!(p.decision === 'block' ? eff.decision !== 'block' : eff.decision === 'allow')) continue
      deps.service.addTaskRule(runId, { id: cardRuleId(runId, `:model_tighten:${p.actionClass}:${++m}:${Date.now()}`), revision: 1, layer: 'task', scope: p.scope, ...(p.origin ? { origin: p.origin } : {}), actionClass: p.actionClass as never, decision: p.decision as never, locked: false, runId, source: 'ai_suggested', createdAt: Date.now(), autoApplied: true })
    }
  }
  type ProposeResult = ToolResult<{ state: string; cardId?: string; appliedRules?: number; note: string }>
  const core = async (ctx: Parameters<AciraTool<Args, { state: string; cardId?: string; appliedRules?: number; note: string }>['run']>[0], args: Args): Promise<ProposeResult> => {
      const rc = deps.runContext(ctx.runId)
      if (!rc) return { ok: false, delivery: 'not_sent', code: 'run_not_running', message: 'This task is not running.', retryable: false }
      // S2 (NG-9): a follow-up turn that carries the rules reviewed earlier in the chat: same sites and same kinds of action carry silently;
      // anything beyond is shown on a compact card (only the new sites / kinds of action).
      let proposals: unknown[] = args.rules
      let sites: string[] = args.sites
      let followUp: { reviewedSites: string[] } | undefined
      const engine = (args as unknown as Record<symbol, EngineRaise | undefined>)[ENGINE_RAISE]
      // SEC-REAL-1 (qwen3 in the real app): under Act freely and Read only the engine shows no task card, but a MODEL proposal still showed one
      // and the run waited on it. The posture is the person's choice: the model cannot bring the card back. Nothing loosens: every action is
      // still decided by the rules (Read only refuses every write; Act freely still asks for every locked class).
      if (!engine && args.target !== 'saved' && (rc.posture === 'skip_confirmations' || rc.posture === 'read_only')) {
        deps.markCardApplied?.(ctx.runId)
        return { ok: true, delivery: 'done', data: { state: 'covered', note: rc.posture === 'read_only' ? POSTURE_READ_ONLY_NOTE : POSTURE_ACT_FREELY_NOTE } }
      }
      // RULED 25 Dec 2026 (review round, finding 1): a run the clock started has nobody to answer a card, and what it may do was settled when it started (the plan the person approved and their saved rules;
      // a remembered answer is not read by such a run). No card, no waiting state, no question about sites: only the rows that tighten are applied, and every step is judged on its own. Nothing is loosened here.
      if (!engine && args.target !== 'saved' && rc.nobodyToAsk) {
        applyTightening(ctx.runId, rc, args.rules.map((raw) => sanitizeProposal(raw)).filter((p): p is NonNullable<typeof p> => p !== null) as TightenRow[])
        return { ok: true, delivery: 'done', data: { state: 'covered', note: UNATTENDED_PLAN_NOTE } }
      }
      // RA-2: the ENGINE decides whether a task needs a card (policy/intent.ts reads the person's words before the first step); a model that calls this tool for a task the engine read as reading
      // (or small talk) does not bring one: nothing here changes anything, and the dispatcher's gate still raises the card at the first write (so the lifted-gate flag is NOT set).
      // DEMO-A: ... unless the model's own proposal asks to change something (an Allow / Ask row for writing, sending, buying, deleting ...): then the card is shown, whatever the words were read as
      if (!engine && args.target !== 'saved' && rc.readingOnly && !proposesActing(args.rules)) {
        // R101 CARD11 (B): a reading task shows no card, so the sites the model needs (a rate, a registry) would ask mid-run: they are shown ONCE now, before any page was read
        if (!rc.readPages && !rc.suspicious && args.sites.length > 0) {
          try {
            await deps.offerSites?.(ctx.runId, args.sites, ctx.signal)
          } catch {
            /* the questions of the run stay */
          }
        }
        return { ok: true, delivery: 'done', data: { state: 'covered', note: READING_ONLY_NOTE } }
      }
      // REVIEW5 A4: ONE blocking card per reading task. A task the engine read as reading shows the card for the model's FIRST proposal that asks to change something (above); a page-steered model cannot raise it again
      // and again (each wait is up to 30 minutes). Later proposals on that run are answered like a reading task's: the rules and the scope question at the first real write (the dispatcher's gate) stay as they are.
      if (!engine && args.target !== 'saved' && rc.readingOnly) {
        if (readingCardShown.has(ctx.runId)) return { ok: true, delivery: 'done', data: { state: 'covered', note: READING_ONLY_NOTE } }
        // (a run is recorded as having shown its card when a card is really shown, below)
        /* the bound is on cards the person had to answer, not on proposals */
      }
      // RA-2: a model proposal is judged by what the card would SHOW: a row the engine drops (an unknown kind of action, a malformed site) never makes a card
      const clean = args.rules.map((raw) => sanitizeProposal(raw)).filter((p): p is NonNullable<typeof p> => p !== null)
      // SEAM4: a task whose permit FAILED is reviewed in full: an envelope reviewed earlier in the chat does not carry it past the card
      const strictPermit = engine?.strict === true || (args.target !== 'saved' && engineByRun.get(ctx.runId)?.strict === true)
      if (args.target !== 'saved' && rc.carried && !strictPermit) {
        // an engine card also checks the kinds of action the person's words imply (pseudo rows; they carry no decision and are never shown)
        const check: Proposal[] = engine ? [...clean, ...engine.classes.map((c) => ({ scope: 'general' as const, actionClass: c }))] : clean
        const beyond = beyondReviewed(rc.carried, args.sites, check)
        if (!beyond) return { ok: true, delivery: 'done', data: { state: 'covered', note: CARRIED_NOTE } }
        proposals = beyond.rules
        sites = beyond.sites
        followUp = { reviewedSites: [...rc.carried.sites] }
      }
      const known = args.target !== 'saved' ? engineByRun.get(ctx.runId) : undefined
      // R101 NOFAT: the engine's "You asked" Allow rows stay under the model's tightening: after the person ran the card, a model Ask / Block for a form submit or a message still applies (a task rule that only raises the verdict)
      // FIX20: what the first loop applied is not applied a second time by the loop below (the development build added the same row twice: a parity difference of the CARD row)
      const tightened = new Set<string>()
      if (!engine && known?.reviewed && args.target !== 'saved') {
        let n = 0
        for (const raw of proposals as unknown[]) {
          const p = sanitizeProposal(raw)
          if (!p || p.scope !== 'website' || !REQUEST_CLEARABLE.has(p.actionClass as never) || (p.decision !== 'ask' && p.decision !== 'block')) continue
          deps.service.addTaskRule(ctx.runId, { id: cardRuleId(ctx.runId, `:model_tighten:${++n}:${Date.now()}`), revision: 1, layer: 'task', scope: 'website', origin: p.origin as string, actionClass: p.actionClass, decision: p.decision, locked: false, runId: ctx.runId, source: 'ai_suggested', createdAt: Date.now(), autoApplied: true })
          tightened.add(`website|${p.origin}|${p.actionClass}|${p.decision}`)
        }
      }
      if (!engine && known?.reviewed) {
        // the person already answered the card Acira raised for this task: only what goes beyond it gets a (compact) card
        // R101 OWN1-FIX (acting-basket: "Do not buy anything" showed a second plan card whose only new row was Pay or buy: Block): a model Block for a risky
        // kind of action on a site the person already reviewed can only RAISE the verdict (Block > Ask), so it never needs a second review: it is applied as a task rule
        // and not shown. Kinds the person's own request names (send / submit) and tier-1 kinds keep the old path (a card when beyond).
        const reviewedEnv = known.reviewed
        const afterSilent = (clean as Array<{ scope: string; origin?: string; decision: string; actionClass: string }>).filter((p) => {
          if (p.scope !== 'website' || p.decision !== 'block' || !p.origin || p.origin === '*' || p.origin.startsWith('mcp:') || REQUEST_CLEARABLE.has(p.actionClass as never)) return true
          const tier = (TIER_OF as Record<string, number | undefined>)[p.actionClass]
          if (tier === undefined || tier < 2) return true
          if (!siteInEnvelope(reviewedEnv, p.origin.replace('://*.', '://'))) return true
          deps.service.addTaskRule(ctx.runId, { id: cardRuleId(ctx.runId, `:model_block:${p.actionClass}:${Date.now()}`), revision: 1, layer: 'task', scope: 'website', origin: p.origin, actionClass: p.actionClass as never, decision: 'block', locked: false, runId: ctx.runId, source: 'ai_suggested', createdAt: Date.now(), autoApplied: true })
          return false
        })
        // R101 CARD (founder: "I got answering fatigue from the first prompt"): ONE card per task. What the model proposes after the person ran the card never raises a second one: a row that TIGHTENS
        // (Ask / Block) is applied as a task rule of this run and not shown; a row that would loosen, or a site the plan did not list, is dropped (the step itself is judged by the rules and the scope
        // check as before, in the run). The AI's own check of the task (Layer B) is merged into the card BEFORE Run, never after.
        applyTightening(ctx.runId, rc, afterSilent, tightened)
        // R101 CARD11 (B): the same for an acting task whose card was answered: a site the plan did not list is offered once (before any page was read), never added silently
        if (!rc.readPages && !rc.suspicious && sites.length > 0) {
          try {
            await deps.offerSites?.(ctx.runId, sites, ctx.signal)
          } catch {
            /* the questions of the run stay */
          }
        }
        deps.markCardApplied?.(ctx.runId)
        // ASK2: sites the model names that a limit of the person's own stops: ONE small card, drawn by the runtime for exactly that rule (once per rule and run), and the answer in one true sentence
        let ruleNote: string | undefined
        if (sites.length > 0 && !rc.suspicious && deps.offerRuleChange) {
          try {
            const res = await deps.offerRuleChange(ctx.runId, sites, ctx.signal)
            if (res === 'allowed' || res === 'kept' || res === 'open') ruleNote = RULE_CHANGE_NOTES[res]
          } catch {
            /* the questions of the run stay */
          }
        }
        return { ok: true, delivery: 'done', data: { state: 'covered', note: ruleNote ?? ENGINE_COVERED_NOTE } }
      }
      let engineClasses: string[] | undefined
      let requested: EngineRaise['requested']
      let engineApps: EngineRaise['apps']
      let noAskPermit: boolean | undefined
      let reading = false
      if (args.target !== 'saved' && (engine || (known && !known.reviewed))) {
        const e = engine ? remember(ctx.runId) : (known as NonNullable<typeof known>)
        for (const c of engine?.classes ?? []) e.classes.add(c)
        if (engine) for (const s of sites) e.sites.add(s)
        // R101 NOFAT: what the person's words name outright stays on the open engine card whatever the model re-proposes (a model re-proposal can only add or tighten)
        if (engine?.requested) e.requested = engine.requested
        if (engine?.plan) e.plan = engine.plan
        if (engine?.apps) e.apps = engine.apps
        if (engine?.noAsk !== undefined) e.noAsk = engine.noAsk
        if (engine?.strict === true) e.strict = true
        noAskPermit = e.noAsk
        // PLAN-FIRST: only the engine's own raise of a task that names no kind of action is a reading card (a model's re-proposal of the card is not: it may propose acting rows)
        reading = engine?.reading === true && e.classes.size === 0
        requested = e.requested
        engineApps = e.apps
        engineClasses = [...e.classes]
        // a model re-proposal of the open engine card keeps the engine's sites (it can add sites, never drop them)
        if (!engine) sites = [...new Set([...e.sites, ...sites])]
      }
      // UPLOAD1: a card without the engine's request (the model raised it) still reads the task permit's cells: only the cells, nothing cleared as "You asked" (no kinds, no sites)
      if (!requested && rc.permitted && args.target !== 'saved') requested = { classes: [], sites: [], permitted: rc.permitted }
      const card = deps.service.buildCardX({
        runId: ctx.runId,
        userMessage: rc.userMessage,
        proposals,
        sites,
        profiles: rc.profiles,
        homeProfileId: rc.homeProfileId,
        posture: rc.posture,
        target: args.target,
        ...(followUp ? { followUp } : {}),
        ...(engineClasses?.length ? { engineClasses: engineClasses as never } : {}),
        ...(requested ? { requested: requested as never } : {}),
        ...(noAskPermit !== undefined ? { noAsk: noAskPermit } : {}),
        ...(engineApps?.length && !followUp && args.target !== 'saved' ? { apps: engineApps } : {}),
        ...(!followUp && args.target !== 'saved' && (engine ? engine.plan : known?.plan) ? { plan: (engine ? engine.plan : known?.plan) as TaskPlan } : {}),
        ...(engine?.checking ? { proposal: { state: 'checking' as const, count: 0 } } : {}),
        ...(reading && args.target !== 'saved' ? { reading: true } : {}),
        ...(args.target !== 'saved' && !rc.readPages && !rc.suspicious ? { beforeReading: true } : {}),
        raisedBy: engine ? 'engine' : 'model',
      })
      // P1 (B15): after the run read page text the model's plan bullets are dropped (the rows stay): the person approved the plan shown BEFORE any page was read
      if (args.target !== 'saved' && args.plan?.length && !rc.readPages && !rc.suspicious) deps.setPlan?.(ctx.runId, args.plan)
      deps.emitCard(card, { target: args.target, runId: ctx.runId })
      if (!engine && args.target !== 'saved' && rc.readingOnly && card.state === 'draft') {
        readingCardShown.add(ctx.runId)
        while (readingCardShown.size > 200) readingCardShown.delete(readingCardShown.values().next().value as string)
      }
      if (card.state === 'covered') {
        deps.markCardApplied?.(ctx.runId)
        return { ok: true, delivery: 'done', data: { state: 'covered', cardId: card.cardId, note: SAVED_COVERED_NOTE } }
      }
      deps.setAwaitingRules?.(ctx.runId, true)
      if (deps.waitForUser === false) {
        return { ok: true, delivery: 'done', data: { state: 'draft', cardId: card.cardId, note: 'The rules are shown to the person. Do not act until they press Run; the task resumes automatically.' } }
      }
      let result: CardApplyResult | null
      // S2 (NG-6): the card does not wait forever (it held one of the run slots and the tabs for up to 8 hours)
      let waitMs = CARD_WAIT_EXPIRY_MS
      try {
        const v = deps.waitExpiryMs?.()
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0) waitMs = v
      } catch {
        /* keep the default */
      }
      const expiry = new AbortController()
      let expired = false
      const timer = waitMs > 0 ? setTimeout(() => ((expired = true), expiry.abort(new Error('expired'))), waitMs) : undefined
      ;(timer as { unref?: () => void } | undefined)?.unref?.()
      const signal = waitMs > 0 ? AbortSignal.any([ctx.signal, expiry.signal]) : ctx.signal
      try {
        result = await (deps.awaitApply ? deps.awaitApply(card, signal) : deps.service.waitForApply(ctx.runId, signal))
      } finally {
        if (timer) clearTimeout(timer)
        deps.setAwaitingRules?.(ctx.runId, false)
      }
      if (!result) {
        for (const c of deps.service.cardsFor(ctx.runId)) if (c.state === 'draft') deps.service.discardCard(c.cardId)
        if (expired && !ctx.signal.aborted) {
          deps.onWaitExpired?.(ctx.runId, waitMs)
          return { ok: false, delivery: 'not_sent', code: 'timeout', message: 'The person did not answer the rules card in time, so the task stopped. Nothing was done.', retryable: false }
        }
        return { ok: false, delivery: 'not_sent', code: 'cancelled', message: 'The person closed the rules card.', retryable: false }
      }
      // R101 F1: what the person reviewed on an engine card (its sites, the kinds of action its rows and the engine decide)
      const mine = engineByRun.get(ctx.runId)
      if (mine && args.target !== 'saved') {
        const classes = new Set<string>([...mine.classes, ...result.card.rows.map((r) => r.rule.actionClass)])
        mine.reviewed = { sites: [...new Set([...(mine.reviewed?.sites ?? []), ...result.card.sites])], classes: [...new Set([...(mine.reviewed?.classes ?? []), ...classes])] }
      }
      deps.markCardApplied?.(ctx.runId)
      return { ok: true, delivery: 'done', data: { state: 'applied', cardId: result.card.cardId, appliedRules: result.taskRules.length + result.savedRules.length, note: appliedNote(deps.takeAnswer?.(ctx.runId)) } }
  }
  return {
    name: 'propose_task_rules',
    description: PROPOSE_TASK_RULES_DESCRIPTION,
    inputSchema: proposeTaskRulesSchema,
    effect: 'read',
    async facts(ctx): Promise<ActionFacts> {
      return { tool: 'propose_task_rules', kind: 'meta', effect: 'read', ...(ctx.runId ? {} : {}) }
    },
    async run(ctx, args0): Promise<ProposeResult> {
      // DEMO-A: a class word Acira does not know is mapped (or reported back with the valid words), never dropped silently
      const fix = normalizeProposalWords(args0.rules)
      const args: Args = fix.mapped.length > 0 ? (Object.assign({}, args0, { rules: fix.rules }) as Args) : args0
      const res = await core(ctx, args)
      if (res.ok && fix.unknown.length > 0) return { ...res, data: { ...res.data, note: res.data.note + unknownWordsNote(fix.unknown) } }
      return res
    },
  }
}

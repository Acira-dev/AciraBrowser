// SPDX-License-Identifier: AGPL-3.0-only
// Backtest (R101 UI-9, spec 105 §2.24): the wire types of rules.backtest {runIds, draft} (mirrors packages/agent-core/src/audit/session-backtest.ts), the plain words for a decision then
// and now, the summary of a result (one sentence per fact), and the draft's edits. The page never evaluates a rule itself: the core's real policy engine decides; this only words it.
// Every word is a catalog message (ui/tr.ts); a rule's own sentence is the Rules page's (describeRuleSentence).
import type { Decision, Posture, Say } from '@contracts'
import { listOf, sayText, tr, type MessageId } from '../../ui/tr'
import { describeRuleSentence, type RuleInput, type StoredRule } from '../rules/model'

export type CantCheckCode = 'cross' | 'element' | 'amount' | 'address' | 'upload' | 'words' | 'amountClass' | 'details'

export interface BacktestRow {
  id: string
  runId: string
  seq: number
  at: number
  offsetMs: number
  kind: string
  actionClass: string
  sentence: string
  say?: Say
  site: string
  was: Decision
  wasSafety?: 'cleared' | 'stopped' | 'asked'
  now?: Decision
  nowSafety?: 'cleared' | 'stopped' | 'asked'
  changed: boolean
  direction?: 'looser' | 'tighter'
  rule?: { names: string[]; ids: string[]; says?: Say[] }
  reason?: string
  reasonSay?: Say
  cantCheck?: string
  cantCheckCode?: CantCheckCode
  quiet?: boolean
}
export interface BacktestSessionBrief { runId: string; chatId: string; chatTitle: string; startedAt: number; durationMs: number; actions: number; changed: number; cantCheck: number }
export interface BacktestResult {
  ok: true
  sessions: BacktestSessionBrief[]
  total: number
  changed: number
  looser: number
  tighter: number
  cantCheck: number
  to: Record<Decision, number>
  loosens: boolean
  draft: boolean
  rows: BacktestRow[]
  truncated: boolean
}

export type DraftOp =
  /** `words`: drafted by the AI from the person's sentence (shown with a tick box). `off`: not ticked, so not part of the test and not applied. Neither goes to the core. */
  | { op: 'add'; rule: RuleInput; words?: true; off?: true; /** Said quietly under a drafted row: it would not match the site as recorded. */ note?: Say }
  | { op: 'edit'; id: string; rule: Partial<RuleInput> }
  | { op: 'remove'; id: string }
export interface Draft { rules: DraftOp[]; posture?: Posture }
export const EMPTY_DRAFT: Draft = { rules: [] }
/** The edits that count: an unticked row is not part of the test and is never applied. */
export const activeRules = (d: Draft): DraftOp[] => d.rules.filter((o) => !('off' in o && o.off))
/** An edit as the core takes it (without the page's own marks). */
export const wireOp = (o: DraftOp): DraftOp => (o.op === 'add' ? { op: 'add', rule: o.rule } : o)
export const draftEmpty = (d: Draft): boolean => activeRules(d).length === 0 && d.posture === undefined

/** What a decision was, as a person says it. */
export const wasPlain = (d: Decision): string => tr(`bt.w.${d}` as MessageId)
/** What it would be now. */
export const nowPlain = (d: Decision): string => tr(`bt.n.${d}` as MessageId)

/** "Blocked by the safety check" / "Allowed (safety check)". */
export function wasWord(r: Pick<BacktestRow, 'was' | 'wasSafety'>): string {
  if (r.wasSafety === 'stopped') return tr('bt.w.stopped')
  if (r.wasSafety === 'cleared') return tr('bt.w.cleared')
  return wasPlain(r.was)
}
export function nowWord(r: Pick<BacktestRow, 'now' | 'nowSafety'>): string {
  if (!r.now) return ''
  if (r.nowSafety === 'stopped') return tr('bt.n.stopped')
  if (r.nowSafety === 'cleared') return tr('bt.n.cleared')
  return nowPlain(r.now)
}
/** Ink of a "now": looser is the danger ink, tighter the full ink. */
export const nowTone = (r: Pick<BacktestRow, 'changed' | 'direction'>): 'quiet' | 'full' | 'danger' => (!r.changed ? 'quiet' : r.direction === 'looser' ? 'danger' : 'full')

/** Why a step can't be re-checked, in the person's language (the core sends the reason as a code; an older core's English text is shown as it is). */
export const cantCheckWhy = (r: Pick<BacktestRow, 'cantCheck' | 'cantCheckCode'>): string => (r.cantCheckCode ? tr(`bt.cc.${r.cantCheckCode}` as MessageId) : (r.cantCheck ?? ''))

/** The second line of a row that changed: the rule that now decides it (its own sentence), else the reason the engine gives. */
export const changeWhy = (r: Pick<BacktestRow, 'rule' | 'reason' | 'reasonSay'>): string => (r.rule?.names[0] ? sayText(r.rule.says?.[0], r.rule.names[0]) : r.reason ? sayText(r.reasonSay, r.reason) : '')

export interface Summary {
  /** The tone of the result, said once: only a result that loosens anything has one. */
  lead?: string
  /** The fact of how many would go differently and how. */
  text: string
  looser: boolean
  /** A separate fact: some actions could not be re-checked. */
  second?: string
}

/** The summary of a result in plain words, one sentence per fact: the tone (only when something would become looser), then how many actions would go differently and how. */
export function summarize(r: Pick<BacktestResult, 'total' | 'changed' | 'looser' | 'tighter' | 'cantCheck' | 'to' | 'sessions'>): Summary {
  const checked = r.total - r.cantCheck
  const second = r.cantCheck > 0 ? tr('bt.sum.cant', { count: r.cantCheck }) : undefined
  if (r.total === 0) return { text: tr('bt.sum.empty'), looser: false }
  if (checked === 0) return { text: tr('bt.sum.allCant', { count: r.total }), looser: false }
  if (r.changed === 0) return { text: tr('bt.sum.none', { rechecked: tr('bt.sum.rechecked', { count: checked }) }), looser: false, ...(second ? { second } : {}) }
  const parts: string[] = []
  if (r.to.ask) parts.push(tr('bt.sum.ask', { count: r.to.ask }))
  if (r.to.block) parts.push(tr('bt.sum.block', { count: r.to.block }))
  if (r.to.allow) parts.push(tr('bt.sum.allow', { count: r.to.allow }))
  const text = tr('bt.sum.head', { changed: r.changed, total: r.total, parts: listOf(parts) })
  return { ...(r.looser > 0 ? { lead: tr('bt.sum.lead') } : {}), text, looser: r.looser > 0, ...(second ? { second } : {}) }
}

/** One line per draft edit: "Add: Ask before clicking on shop.example". */
export function opSentence(op: DraftOp, saved: readonly StoredRule[]): string {
  if (op.op === 'add') return tr('bt.op.add', { rule: describeRuleSentence({ scope: op.rule.scope, ...(op.rule.origin ? { origin: op.rule.origin } : {}), ...(op.rule.element ? { element: op.rule.element } : {}), actionClass: op.rule.actionClass, decision: op.rule.decision, ...(op.rule.amountCapMinor ? { amountCapMinor: op.rule.amountCapMinor } : {}) }) })
  const base = saved.find((r) => r.id === op.id)
  const rule = base ? describeRuleSentence(base) : tr('bt.op.aRule')
  if (op.op === 'remove') return tr('bt.op.remove', { rule })
  const next = op.rule.decision ?? base?.decision
  return next && base && next !== base.decision ? tr('bt.op.changeNow', { rule, decision: tr(next === 'allow' ? 'permission.allow' : next === 'ask' ? 'site.ask' : 'permission.block') }) : tr('bt.op.change', { rule })
}

/** The decision a saved rule has in this draft (an edit changes it, a removal ends it). */
export function effectiveDecision(rule: StoredRule, draft: Draft): Decision | 'removed' {
  for (const op of [...draft.rules].reverse()) {
    if (op.op === 'remove' && op.id === rule.id) return 'removed'
    if (op.op === 'edit' && op.id === rule.id && op.rule.decision) return op.rule.decision
  }
  return rule.decision
}

/** Sets a saved rule's decision in the draft, replacing any earlier edit of the same rule; its own decision clears the edit. */
export function withDecision(draft: Draft, rule: StoredRule, decision: Decision): Draft {
  const rest = draft.rules.filter((op) => !('id' in op && op.id === rule.id))
  return { ...draft, rules: decision === rule.decision ? rest : [...rest, { op: 'edit', id: rule.id, rule: { decision } }] }
}
export function withRemoval(draft: Draft, rule: StoredRule): Draft {
  const rest = draft.rules.filter((op) => !('id' in op && op.id === rule.id))
  return { ...draft, rules: [...rest, { op: 'remove', id: rule.id }] }
}
/** Rows the AI drafted from words: each arrives ticked (it tightens) or unticked (it would let Acira do more). */
const RANK_OF: Record<Decision, number> = { allow: 0, ask: 1, block: 2 }
const rowKey = (r: RuleInput): string => `${r.origin ?? ''}|${r.actionClass}`
/** Drafting again adds only what is new: the same website, kind of action and decision is one row; a stricter row for the same website and kind of action keeps the tick and the looser tightening row is shown unticked. */
export const withWords = (draft: Draft, ops: ReadonlyArray<{ rule: RuleInput; ticked: boolean; note?: Say }>): Draft => {
  let rules = [...draft.rules]
  for (const o of ops) {
    if (rules.some((x) => x.op === 'add' && x.rule.origin === o.rule.origin && x.rule.actionClass === o.rule.actionClass && x.rule.decision === o.rule.decision && x.rule.scope === o.rule.scope)) continue
    let ticked = o.ticked
    if (ticked) {
      const rank = RANK_OF[o.rule.decision]
      const rivals = rules.filter((x) => x.op === 'add' && x.words && !x.off && rowKey(x.rule) === rowKey(o.rule) && x.rule.decision !== 'allow')
      if (rivals.some((x) => x.op === 'add' && RANK_OF[x.rule.decision] >= rank)) ticked = false
      else rules = rules.map((x) => (rivals.includes(x) ? ({ ...x, off: true as const } as DraftOp) : x))
    }
    rules.push({ op: 'add', rule: o.rule, words: true, ...(ticked ? {} : { off: true as const }), ...(o.note ? { note: o.note } : {}) })
  }
  return { ...draft, rules }
}
export const withTick = (draft: Draft, index: number, on: boolean): Draft => ({ ...draft, rules: draft.rules.map((o, i): DraftOp => { if (i !== index || o.op !== 'add') return o; const { off: _drop, ...rest } = o; void _drop; return on ? rest : { ...rest, off: true } }) })
/** A drafted row's decision, changed in place. Making it Allow (it lets Acira do more) unticks it: the person must tick it again on purpose. */
export const withRowDecision = (draft: Draft, index: number, decision: Decision): Draft => ({ ...draft, rules: draft.rules.map((o, i): DraftOp => (i === index && o.op === 'add' ? { ...o, rule: { ...o.rule, decision }, ...(decision === 'allow' ? { off: true as const } : {}) } : o)) })
/** The draft as it was tested: the edits that count and the posture, as one string. Apply is only possible on a draft that is the tested one. */
export const draftSignature = (d: Draft): string => JSON.stringify([activeRules(d).map(wireOp), d.posture ?? null])
/** Does anything in this draft let Acira do more? (An Allow row, a rule changed to a looser decision or taken out, a posture that skips confirmations.) Decided from the rows themselves, never from what the backtest found in recorded steps. */
export function draftLoosens(d: Draft, saved: ReadonlyArray<{ id: string; decision: Decision }>): boolean {
  if (d.posture === 'skip_confirmations') return true
  return activeRules(d).some((o) => {
    if (o.op === 'add') return o.rule.decision === 'allow'
    const base = saved.find((r) => r.id === o.id)
    if (o.op === 'remove') return !base || base.decision !== 'allow'
    return !!o.rule.decision && (!base || RANK_OF[o.rule.decision] < RANK_OF[base.decision])
  })
}
export const loosensRow = (o: DraftOp): boolean => o.op === 'add' && o.rule.decision === 'allow'
export const withoutOp = (draft: Draft, index: number): Draft => ({ ...draft, rules: draft.rules.filter((_, i) => i !== index) })
export const withAdded = (draft: Draft, rule: RuleInput): Draft => ({ ...draft, rules: [...draft.rules, { op: 'add', rule }] })
export const withPosture = (draft: Draft, posture: Posture | undefined): Draft => {
  const { posture: _drop, ...rest } = draft
  void _drop
  return posture ? { ...rest, posture } : rest
}

/** The words the core's refusal carries (a draft that a real save would refuse), without its code. */
export function refusalText(e: unknown): string {
  const m = e instanceof Error ? e.message : ''
  const text = m.replace(/^[A-Z_]+:\s*/, '').trim()
  return text ? tr('bt.refused', { reason: `${text.charAt(0).toLowerCase()}${text.slice(1)}` }) : tr('bt.failed')
}

const POSTURE_IDS: ReadonlyArray<{ id: Posture; label: MessageId }> = [
  { id: 'read_only', label: 'setup.care.readOnly' },
  { id: 'ask_first', label: 'setup.care.askFirst' },
  { id: 'skip_confirmations', label: 'al.p.free' },
]
/** The posture choices, worded in the person's language. */
export const postureOptions = (): ReadonlyArray<{ id: Posture; label: string }> => POSTURE_IDS.map((p) => ({ id: p.id, label: tr(p.label) }))

// SPDX-License-Identifier: AGPL-3.0-only
// R101 NEG: a limit the person states INSIDE their own task ("fill the form but do NOT submit it", "add it to the basket, do not buy anything") that can only
// TIGHTEN what applies today (Ask -> Block, Allow -> Ask / Block) is applied at once and silently, for THIS task only (a task rule: never saved, never "Always"),
// and is SHOWN (a "You asked" row on the plan card, or one quiet line in the chat), not asked. Anything that would LOOSEN (an Allow, a removed Block, a wider site list),
// every site list ("only use X", "stop using X"), a spending cap and an account stay with the explicit card, unchanged.
// The decision is deterministic: the parsed rule is compared with the effective policy (saved rules + this task's rules); the model's wording decides nothing.
import type { ActionClass, Decision, Posture, Rule } from '../contracts'
import { effectiveFor } from './card'
import { GENERAL_ROW_LABELS } from './row-labels' // CUT2A
import type { ParsedRequest, ParsedRule } from './rule-nl'
import { cardRuleId, siteTag } from './rule-ids'

const RANK: Record<Decision, number> = { allow: 0, ask: 1, block: 2 }

/** Task rules the engine wrote from the person's own typed limit carry this id prefix (the plan card shows them as "You asked" rows). */
export const LIMIT_ID_PREFIX = 'limit:'

export function isLimitRule(r: Pick<Rule, 'id' | 'layer' | 'source'>): boolean {
  return r.layer === 'task' && r.source === 'user' && r.id.startsWith(LIMIT_ID_PREFIX)
}

export interface LimitSplit {
  /** Parsed rules that are strictly stricter than what applies now: applied silently. */
  tighten: ParsedRule[]
  /** Everything else (loosening, caps, accounts, whole-site rows): stays with the explicit card. */
  rest: ParsedRule[]
}

/**
 * Splits what the words ask. `undefined` = the whole sentence goes to the card as before (a site list is part of it: it acts on running tabs and on the chat, so it is never
 * half-applied). A rule equal to what already applies is dropped (nothing to change, nothing to ask).
 */
/**
 * FIX16 (R6-05): what applies TODAY, where the device cannot evaluate it. A release build has no evaluation of the rules (`effectiveFor` is a strict stand-in: a locked Ask for everything), so a worded
 * tightening ("..., but ask me before you send" under "Act freely") read against it is "already in force", is dropped, and the server's real cell (Allow) decides: the send runs with no question. `before`
 * is the cell the SERVER delivered for this task (the permit's grid); `unknown` says that the build has none: a tightening is then never judged against the stand-in, it is carried (card rows, a hold).
 * Neither is set in a development build (the local evaluation is the truth there): nothing changes.
 */
export interface BeforeCells {
  before?: (cls: ActionClass, origin: string | undefined) => { decision: Decision; locked: boolean } | undefined
  unknown?: boolean
}

/** the Before of a class-specific rule: the delivered cell, else the local evaluation; undefined = UNKNOWN (a release build with no delivered cell) */
export function beforeOf(r: Pick<ParsedRule, 'actionClass' | 'origin'>, ctx: BeforeCells & { posture: Posture; saved: readonly Rule[]; task: readonly Rule[]; home: string }): { decision: Decision; locked: boolean } | undefined {
  const cell = ctx.before?.(r.actionClass as ActionClass, r.origin)
  if (cell) return cell
  if (ctx.unknown) return undefined
  return effectiveFor(r.actionClass as ActionClass, r.origin, ctx.posture, ctx.saved, ctx.home, ctx.task)
}

export function splitTightening(parsed: ParsedRequest, ctx: { posture: Posture; saved: readonly Rule[]; task: readonly Rule[]; home: string } & BeforeCells): LimitSplit | undefined {
  if (!parsed.understood || parsed.sitePlan?.only?.length || parsed.sitePlan?.remove?.length) return undefined
  const tighten: ParsedRule[] = []
  const rest: ParsedRule[] = []
  for (const r of parsed.rules) {
    // agent review round 2: a forbidden page gesture (a Block of every action on the controls named by it) only ever tightens: applied at once like any other limit of the task
    if (r.scope === 'element' && r.decision === 'block' && r.element) {
      tighten.push(r)
      continue
    }
    if (r.allowOnly || r.amountCapMinor !== undefined || r.profileId || r.actionClass === '*') {
      rest.push(r)
      continue
    }
    const eff = beforeOf(r, ctx)
    if (!eff) {
      // FIX16: a release build with no cell for it: never "equal / already in force". RULED 10 Dec 2026 by the team (FIX21 follow-up): an UNKNOWN Before is a tightening ONLY for an Ask / Block target (the
      // class goes to a stricter value than any the device knows): the person's own words are applied silently, as in development (no card, no wait; a rule equal to what the server already says is harmless).
      // An Allow target is never silent (and never read against the stand-in as "stricter"): it keeps the card. When in doubt, the card.
      if (r.decision === 'allow') rest.push(r)
      else tighten.push(r)
      continue
    }
    if (RANK[r.decision] > RANK[eff.decision]) tighten.push(r)
    else if (RANK[r.decision] < RANK[eff.decision]) rest.push(r)
    // equal: already in force
  }
  return { tighten, rest }
}

/** The task rule of a parsed limit. One id per (run, kind of action, site): saying it twice is one rule. */
export function limitRuleOf(p: ParsedRule, runId: string, now: number): Rule {
  return {
    id: cardRuleId(runId, `:${p.actionClass}:${siteTag(p.origin)}${p.element ? `:${siteTag(p.element.origin)}:${p.element.namePattern}` : ''}`, LIMIT_ID_PREFIX), // FIX9: an opaque id (the site is the rule's own `origin`, never part of its id)
    revision: 1,
    layer: 'task',
    scope: p.scope,
    ...(p.origin ? { origin: p.origin } : {}),
    ...(p.element ? { element: { origin: p.element.origin, namePattern: p.element.namePattern } } : {}), // agent review round 2: a forbidden page gesture binds to the controls it names
    actionClass: p.actionClass,
    decision: p.decision,
    locked: false,
    runId,
    source: 'user',
    createdAt: now,
  }
}

const LABELS = new Map<string, string>(GENERAL_ROW_LABELS.map((l) => [l.actionClass, l.label]))

/** "submit a form" / "pay or buy on shop.example": what the quiet chat line names. */
export function limitWhat(r: Pick<Rule, 'actionClass' | 'origin'>): string {
  const label = (LABELS.get(r.actionClass) ?? String(r.actionClass).replace(/_/g, ' ')).toLowerCase()
  let site = ''
  if (r.origin && r.origin !== '*') {
    try {
      site = ` on ${new URL(r.origin.replace('://*.', '://')).hostname.replace(/^www\./, '')}`
    } catch {
      site = ''
    }
  }
  return `${label}${site}`
}


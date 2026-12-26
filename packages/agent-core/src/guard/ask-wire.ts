// SPDX-License-Identifier: AGPL-3.0-only
// WIRE1: the wire form of the two decisions that moved (group 1): the question model (`decide_ask`) and "may an answer be learned" (`record_answer`). ONE module, used by BOTH ends: the device
// turns an `AskInput` into typed facts and reads the verdict back; the server (bundled from this very source) turns the facts back into the SAME `AskInput` and runs the SAME pure functions.
// Everything here is content-free: enums, booleans, registrable-site-like labels and opaque keys, each checked against a closed pattern BEFORE it is sent. A value that does not fit is not
// sent at all (`null`): the caller then asks the person, it never guesses. `trace` (test-only text) and the run id (`taskId`, routing only) never go on the wire.
import type { AskFacts, AskPoint, AskRule, ClearLevel } from '../policy/ask-model'
import type { AnswerChoice, AnswerNote, AskInput, AskOutcome, LearnOutcome } from './decision-client'
import { ASK_RULE_CLASS } from './reason-classes' // FIX5: the words (a cut build does not ship guard/reasons.ts)
import { ACTION_CLASSES, ANSWER_CHOICES, ASK_LIMITS, ASK_POINTS, ASK_RULES, CLEAR_LEVELS, FAMILY_RE, KEY_RE, LABEL_RE, REASON_RE } from './vocab'

export interface AskWire {
  point: AskPoint
  reason: string
  family: string
  place: string
  dest_place?: string
  carried_known: boolean
  carried_labels: string[]
  foreign_labels: string[]
  person_rule: boolean
  locked: boolean
  injection: boolean
  form_commit: boolean
  beyond_request: boolean
  verified: boolean
  search_title: boolean
  clear: Array<{ place: string; level: ClearLevel }>
  flows: Array<{ from: string; to: string; title_only: boolean; web_search: boolean; doc_dest: boolean; any_read: boolean }>
  remembered: string[]
}
export interface AskOutcomeWire { decision: 'ask' | 'pass'; rule: AskRule; key?: string }
export interface AnswerWire { choice: AnswerChoice; action_class: string; family: string; reason: string; ask_key?: string }
export interface LearnWire { learn: { allowed: boolean }; rule_row_allowed: boolean; remember?: { ask_key: string; scope: 'run' } }

const label = (v: unknown): v is string => typeof v === 'string' && LABEL_RE.test(v)
const labels = (v: unknown, max: number): v is string[] => Array.isArray(v) && v.length <= max && v.every(label)
const key = (v: unknown): v is string => typeof v === 'string' && KEY_RE.test(v)
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v)

/** The question as typed facts, or null when something does not fit the closed patterns (then it is not sent). */
export function askToWire(i: AskInput): AskWire | null {
  const f = i.facts
  if (!oneOf(ASK_POINTS, f.point) || typeof f.reason !== 'string' || !REASON_RE.test(f.reason) || typeof f.family !== 'string' || !FAMILY_RE.test(f.family)) return null
  if (!label(f.site) || (f.dest && !label(f.dest))) return null
  if (f.carried !== undefined && !labels(f.carried, ASK_LIMITS.labels)) return null
  if (!labels(f.tabForeign, ASK_LIMITS.labels)) return null
  const sites = i.clearance.sites
  if (!Array.isArray(sites) || sites.length > ASK_LIMITS.clear || !sites.every(([p, l]) => label(p) && oneOf(CLEAR_LEVELS, l))) return null
  const flows = i.clearance.flows
  if (!Array.isArray(flows) || flows.length > ASK_LIMITS.flows || !flows.every((x) => label(x.from) && label(x.to))) return null
  if (!Array.isArray(i.remembered) || i.remembered.length > ASK_LIMITS.remembered || !i.remembered.every(key)) return null
  return {
    point: f.point, reason: f.reason, family: f.family, place: f.site,
    ...(f.dest ? { dest_place: f.dest } : {}),
    carried_known: f.carried !== undefined, carried_labels: f.carried ? [...f.carried] : [], foreign_labels: [...f.tabForeign],
    person_rule: !!f.personRule, locked: !!f.locked, injection: !!f.injection, form_commit: f.formCommit === true,
    beyond_request: !!f.beyondRequest, verified: f.verified === true, search_title: f.searchTitle === true,
    clear: sites.map(([place, level]) => ({ place, level })),
    flows: flows.map((x) => ({ from: x.from, to: x.to, title_only: x.titleOnly === true, web_search: x.webSearch === true, doc_dest: x.docDest === true, any_read: x.anyRead === true })),
    remembered: [...i.remembered],
  }
}

/** The inverse, for the server: the SAME `AskInput` the device had (everything the decision reads; `trace` and `taskId` are not part of it). The caller has validated the shape. */
export function askFromWire(w: AskWire): AskInput {
  const facts: AskFacts = {
    point: w.point, reason: w.reason, family: w.family, site: w.place,
    ...(w.dest_place ? { dest: w.dest_place } : {}),
    ...(w.carried_known ? { carried: [...w.carried_labels] } : {}),
    tabForeign: [...w.foreign_labels],
    ...(w.person_rule ? { personRule: true } : {}), ...(w.locked ? { locked: true } : {}), ...(w.injection ? { injection: true } : {}), ...(w.form_commit ? { formCommit: true } : {}),
    ...(w.beyond_request ? { beyondRequest: true } : {}), ...(w.verified ? { verified: true } : {}), ...(w.search_title ? { searchTitle: true } : {}),
  }
  return {
    facts,
    clearance: {
      sites: w.clear.map((x): [string, ClearLevel] => [x.place, x.level]),
      flows: w.flows.map((x) => ({ from: x.from, to: x.to, ...(x.title_only ? { titleOnly: true } : {}), ...(x.web_search ? { webSearch: true } : {}), ...(x.doc_dest ? { docDest: true } : {}), ...(x.any_read ? { anyRead: true } : {}) })),
    },
    remembered: [...w.remembered],
  }
}

export function askOutcomeToWire(o: AskOutcome): AskOutcomeWire {
  return { decision: o.decision, rule: o.rule, ...(o.key ? { key: o.key } : {}) }
}

/** The device reads a verdict back: anything that is not exactly the closed shape is null (the caller asks the person). */
export function askOutcomeFromWire(v: unknown): AskOutcome | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  if (Object.keys(o).some((k) => k !== 'decision' && k !== 'rule' && k !== 'key')) return null
  if ((o.decision !== 'ask' && o.decision !== 'pass') || !oneOf(ASK_RULES, o.rule)) return null
  if (o.key !== undefined && !key(o.key)) return null
  // WIRE2: the coarse reason class of the rule is the SAME table the local client uses (guard/reasons.ts), so a remote answer equals a local one to the last field
  return { decision: o.decision, rule: o.rule, ...(o.key !== undefined ? { key: o.key } : {}), reason_class: ASK_RULE_CLASS[o.rule] ?? 'cannot_check' } as AskOutcome
}

export function answerToWire(n: AnswerNote): AnswerWire | null {
  if (!oneOf(ANSWER_CHOICES, n.choice) || !oneOf(ACTION_CLASSES, n.actionClass)) return null
  if (typeof n.family !== 'string' || !FAMILY_RE.test(n.family) || typeof n.reason !== 'string' || !REASON_RE.test(n.reason)) return null
  if (n.askKey !== undefined && !key(n.askKey)) return null
  return { choice: n.choice, action_class: n.actionClass, family: n.family, reason: n.reason, ...(n.askKey ? { ask_key: n.askKey } : {}) }
}

export function answerFromWire(w: AnswerWire): AnswerNote {
  return { choice: w.choice, actionClass: w.action_class, family: w.family, reason: w.reason, ...(w.ask_key ? { askKey: w.ask_key } : {}) }
}

export function learnToWire(o: LearnOutcome): LearnWire {
  return { learn: { allowed: o.learnable }, rule_row_allowed: false, ...(o.remember ? { remember: { ask_key: o.remember, scope: 'run' as const } } : {}) }
}

export function learnFromWire(v: unknown): LearnOutcome | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  const o = v as { learn?: { allowed?: unknown }; remember?: { ask_key?: unknown; scope?: unknown } }
  if (typeof o.learn !== 'object' || o.learn === null || typeof o.learn.allowed !== 'boolean') return null
  if (o.remember === undefined) return { learnable: o.learn.allowed }
  if (typeof o.remember !== 'object' || o.remember === null || o.remember.scope !== 'run' || !key(o.remember.ask_key)) return null
  return { learnable: o.learn.allowed, remember: o.remember.ask_key }
}

// SPDX-License-Identifier: AGPL-3.0-only
// GUARD CUT part 3 (SEAM5 part 4): the CLOSED, typed reason-code vocabulary the step gate needs instead of Acira's internal rule ids. Every id test of the gate (guard/reasons.ts helpers) has a twin
// here that reads CODES only, and the ONE table that knows ids (`REASON_CODE_OF_ID` + the patterns of `reasonCodeOf`) belongs to the deciding side: the server computes the codes next to its rule ids
// and sends the codes (CUT.md: the wire change), so a device never needs an id. test/guard/reason-codes.test.ts proves (1) every twin equals today's id helper on every id the sources produce, and
// (2) the random-id mutation: renaming every internal id consistently on the deciding side leaves every gate answer unchanged.
// This unit does not switch runtime/dispatcher.ts (another builder's file) to the twins: that is one mechanical change per call site, listed in CUT.md.

export type ReasonCode =
  | 'plan_miss' | 'plan_miss_sensitive' // scope.not_in_plan / scope.sensitive_not_in_plan
  | 'floor_exec_download' | 'floor_user_named_scheme' // two of the floor ids the gate tells apart
  | 'q_not_asked' | 'q_structural_only' | 'q_doubt_refused' // the quarantine ids the gate tells apart
  | 'mask_flow' | 'editor_save'
  | 'default_row' // one of Acira's default rows (default.*)
  | 'saved_rule' // a saved rule of the person (rule_*)
  | 'own_answer' // the question model's / a learned answer's part (ask.*, learned.*, *:asked:*)
  | 'egress_open' | 'egress_named' | 'egress_own_site' | 'egress_held' | 'egress_secret' | 'egress_risk' | 'egress_hard' | 'egress_private_data' | 'egress_cap' // SRV2: the coarse codes of the data-leaving answer (event data, reports)
  | 'other' // any other id: nothing the gate tests for

export const REASON_CODES: readonly ReasonCode[] = [
  'plan_miss', 'plan_miss_sensitive', 'floor_exec_download', 'floor_user_named_scheme', 'q_not_asked', 'q_structural_only', 'q_doubt_refused', 'mask_flow', 'editor_save', 'default_row', 'saved_rule',
  'own_answer', 'egress_open', 'egress_named', 'egress_own_site', 'egress_held', 'egress_secret', 'egress_risk', 'egress_hard', 'egress_private_data', 'egress_cap', 'other',
]

// ---- the deciding side (server; the local client): ids -> codes ----------------------------------------------------------------------------------------------------------------------------
/** FIX4: the most codes one answer carries on the wire (a step names a handful of rules at most). */
export const MAX_REASON_CODES = 16
/** FIX4: the methods whose answers carry `reasonCodes` next to their rule ids, and how many codes an answer must carry (the number of ids). SRV2: an egress answer has no id and no codes: its coarse `code` is the whole. */
export const CODED_ANSWER_COUNT: Readonly<Record<string, (answer: Record<string, unknown>) => number | null>> = {
  step: (a) => (Array.isArray(a.ruleIds) ? a.ruleIds.length : null),
  decideCase: (a) => (Array.isArray(a.ruleIds) ? a.ruleIds.length : null),
}
/** FIX4: is `v` a list of at most 16 codes of the closed vocabulary (when `count` is given: exactly that many)? */
export function validReasonCodes(v: unknown, count?: number): v is ReasonCode[] {
  return Array.isArray(v) && v.length <= MAX_REASON_CODES && (count === undefined || v.length === count) && v.every((c) => typeof c === 'string' && (REASON_CODES as readonly string[]).includes(c))
}
/** FIX4: does this answer of `method` carry the codes it must (the methods of `CODED_ANSWER_COUNT`), valid and one per id? Any other method: nothing to check. */
export function codedAnswerOk(method: string, answer: unknown): boolean {
  const count = CODED_ANSWER_COUNT[method]
  if (!count) return true
  if (typeof answer !== 'object' || answer === null) return false
  const n = count(answer as Record<string, unknown>)
  return n !== null && validReasonCodes((answer as { reasonCodes?: unknown }).reasonCodes, n)
}
// ---- the device (the gate): codes only. Each is the twin of the guard/reasons.ts helper of the same name. --------------------------------------------------------------------------------------
type Codes = readonly ReasonCode[] | undefined
export const codeIsDefaultOnly = (c: Codes): boolean => !!c && c.length > 0 && c.every((x) => x === 'default_row')
export const codeIsPlanMiss = (c: Codes): boolean => (c ?? []).some((x) => x === 'plan_miss' || x === 'plan_miss_sensitive')
export const codeIsPlanMissSensitive = (c: Codes): boolean => (c ?? []).includes('plan_miss_sensitive')
export const codeIsPlainPlanMiss = (c: Codes): boolean => (c ?? []).includes('plan_miss')
export const codeIsOnly = (c: Codes, code: ReasonCode): boolean => (c ?? []).length === 1 && (c ?? [])[0] === code
export const codeFirstIs = (c: Codes, code: ReasonCode): boolean => (c ?? [])[0] === code
export const hasCode = (c: Codes, code: ReasonCode): boolean => (c ?? []).includes(code)
export const codeIsStructuralOnly = (c: Codes): boolean => (c ?? []).length > 0 && (c ?? []).every((x) => x === 'q_structural_only')
export const codeHasSavedRule = (c: Codes): boolean => (c ?? []).includes('saved_rule')
export const codeHasOwnAnswer = (c: Codes): boolean => (c ?? []).includes('own_answer')

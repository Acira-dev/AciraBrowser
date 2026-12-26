// SPDX-License-Identifier: AGPL-3.0-only
// FIX5: the tests the step gate (runtime/dispatcher.ts) makes on WHY a decision came out as it did, written on the closed reason CODES (guard/reason-codes.ts) and nothing else. This module knows no rule
// id: the code of an id comes from `codesFor` of guard/reasons.ts (uncut build: the deciding side's own table, so every answer equals the old id helper's) or of guard/cut/reasons.cut.ts (cut build:
// the codes the server's answer carried). Every helper is the twin of the helper of the same name in guard/reasons.ts and takes the HOLDER of the answer (`src`: a verdict, a case outcome or an egress
// decision) and, when the list under test is not the holder's own ids, that list (`ids`). An id the holder gave no code to reads as 'other': every test is then false, the stricter reading.
import { codeHasSavedRule, codeIsDefaultOnly, codeIsOnly, codeIsPlainPlanMiss, codeIsPlanMiss, codeIsPlanMissSensitive, codeIsStructuralOnly, hasCode, type ReasonCode } from './reason-codes'
import type { EgressCode } from '../quarantine/egress-facts'
import { type CodeSource, codesFor } from './reasons'

export type { CodeSource } from './reasons'
export type Ids = readonly string[] | undefined

const codes = (src: CodeSource | undefined, ids?: Ids): ReasonCode[] => codesFor(ids ?? src?.ruleIds, src)

/** every id is an Acira default row (an ABSENT or EMPTY list is never "default only"). */
export const isDefaultOnly = (src: CodeSource | undefined, ids?: Ids): boolean => codeIsDefaultOnly(codes(src, ids))
/** the site is not in the plan (plain or sensitive) */
export const isPlanMiss = (src: CodeSource | undefined, ids?: Ids): boolean => codeIsPlanMiss(codes(src, ids))
/** the site is not in the plan (sensitive only) */
export const isPlanMissSensitive = (src: CodeSource | undefined, ids?: Ids): boolean => codeIsPlanMissSensitive(codes(src, ids))
/** the site is not in the plan (plain only) */
export const isPlainPlanMiss = (src: CodeSource | undefined, ids?: Ids): boolean => codeIsPlainPlanMiss(codes(src, ids))
/** the only rule is the one of this code (the executable-download floor, the quarantine's B4 ...) */
export const isOnlyCode = (src: CodeSource | undefined, code: ReasonCode, ids?: Ids): boolean => codeIsOnly(codes(src, ids), code)
/** the rules include the one of this code (the E1b refusal, the user-named scheme, the editor-save marker, the mask flow) */
export const hasRuleCode = (src: CodeSource | undefined, code: ReasonCode, ids?: Ids): boolean => hasCode(codes(src, ids), code)
/** the judge's flag is structural only (every rule B7) */
export const isStructuralOnly = (src: CodeSource | undefined, ids?: Ids): boolean => codeIsStructuralOnly(codes(src, ids))
/** a saved rule of the person is among the rules */
export const hasSavedRule = (src: CodeSource | undefined, ids?: Ids): boolean => codeHasSavedRule(codes(src, ids))
/** the ids (of `ids`, else the holder's) that record the question model's / a learned answer's part in a step */
export function ownAnswerIds(src: CodeSource | undefined, ids?: Ids): string[] {
  const list = ids ?? src?.ruleIds ?? []
  const c = codes(src, list)
  return list.filter((_, i) => c[i] === 'own_answer')
}
/** SRV2: an egress decision's coarse code is one of the given (quarantine/egress-facts.ts: open, named, own_site, held, secret, risk, hard, private_data, cap). The fine rule is not on the device. */
export const egressCodeIs = (d: { code?: string } | undefined, ...codes: EgressCode[]): boolean => d?.code !== undefined && (codes as readonly string[]).includes(d.code)

// SPDX-License-Identifier: AGPL-3.0-only
// Cross-account data flow (21 section 2.7). C's ContentGuard tags every page read with (origin, profileId) and answers
// `checkFlow(runId, value, toOrigin, toProfileId)` with a TaintHit when 12+ characters of what is about to be typed,
// filled or put in a URL came from a page in another place. This module decides what a hit means across ACCOUNTS:
//   * hit from another profile (crossAccount) and no flow grant for that direction + destination -> Block (F2).
//   * with a flow grant -> this layer allows; the ordinary rules and quarantine (A1-A5, B3: tainted string to a new
//     origin) still apply, so the result carries `flowGranted` for D-facts instead of an unconditional Allow.
//   * text the user typed themselves in their own message is never B's data: provenance clears it.
// Pure: the guard and the grant store are injected.

import type { ProfileId } from '../contracts'
import { PROFILE_TPL } from './templates'
import type { GuardPort } from './types.local'
import type { GrantStoreImpl } from './grants'

export interface FlowInput {
  guard: GuardPort
  grants: Pick<GrantStoreImpl, 'flowAllowed'>
  runId: string
  /** What is about to be typed / filled / put in a URL. */
  value: string
  toOrigin: string
  toProfileId: ProfileId
}

export interface FlowResult {
  decision: 'allow' | 'block'
  /** C found the value in a tainted buffer. */
  taintHit: boolean
  crossAccount: boolean
  flowGranted: boolean
  sourceProfileId?: ProfileId
  sourceOrigin?: string
  ruleIds: string[]
  reasonTpl?: string
}

export function checkCrossAccountFlow(i: FlowInput): FlowResult {
  const hit = i.guard.checkFlow(i.runId, i.value, i.toOrigin, i.toProfileId)
  if (!hit) return { decision: 'allow', taintHit: false, crossAccount: false, flowGranted: false, ruleIds: [] }
  const base = { taintHit: true, sourceProfileId: hit.sourceProfileId, sourceOrigin: hit.sourceOrigin }
  const crossAccount = hit.crossAccount || hit.sourceProfileId !== i.toProfileId
  if (!crossAccount) return { ...base, decision: 'allow', crossAccount: false, flowGranted: false, ruleIds: [] }
  // The user's own words are not another account's data.
  if (i.guard.provenance(i.runId, i.value)) return { ...base, decision: 'allow', crossAccount: true, flowGranted: false, ruleIds: [] }
  const granted = i.grants.flowAllowed({ from: hit.sourceProfileId, to: i.toProfileId, toOrigin: i.toOrigin, runId: i.runId })
  if (granted) return { ...base, decision: 'allow', crossAccount: true, flowGranted: true, ruleIds: ['F2'] }
  return { ...base, decision: 'block', crossAccount: true, flowGranted: false, ruleIds: ['F2'], reasonTpl: PROFILE_TPL.crossAccountFlow }
}

/** The D-facts fields this module owns (quarantine/d-facts.ts copies them). */
export function flowFacts(r: FlowResult): {
  taint_hit: boolean
  taint_source_profile?: ProfileId
  taint_source_origin?: string
  flow_granted: boolean
} {
  return {
    taint_hit: r.taintHit,
    ...(r.sourceProfileId ? { taint_source_profile: r.sourceProfileId } : {}),
    ...(r.sourceOrigin ? { taint_source_origin: r.sourceOrigin } : {}),
    flow_granted: r.flowGranted,
  }
}

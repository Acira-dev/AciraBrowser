// SPDX-License-Identifier: AGPL-3.0-only
// FIX9 (item 3, E2E1 OURS-1, RULED 10 Dec 2026 by the team): the ONE way a floor class is lifted, and only by the person's own hand. The development build's step decision (policy/step-decide.ts, the
// `private_network` branch of the floors) lets a rule the PERSON saved for one website ("this site may reach a local or private address", saved through policy/rules-service.ts) turn the private-network
// floor's Block into the ordinary decision; nothing else lifts it (not a model's row, not a learned answer, not a card row, not a task rule, not a rule for another host or port).
// A release build decides on Acira's server, and its device floors (guard/cut/floors.cut.ts `hardStep`) made every non-read step on a private address a Block over the server's Allow, so that
// person's rule never worked there. The device now lifts the floor under EXACTLY the development condition below, read from the typed record alone (the rule fields and the per-rule binding bit `b.pn`
// that the device computed from the person's rule and the destination), and a lifted floor is still only a floor: the server's answer must itself be an Allow for the step to run (a floor never
// creates an allow), and the other floors of the record (executable, read-only, human check ...) stay in force.
import type { OneRecord, StepRecord } from './decision-client'

/**
 * The index (into `rec.rules`) of the rule that lifts the private-network floor of this evaluation, or -1. The development condition (policy/step-decide.ts), field for field:
 * the class of the evaluation is `private_network`, and a SAVED rule (listed in `rec.saved`, layer `user`) that the person made himself (`source` `user`), for one website (scope `website`), deciding
 * Allow, for the class `private_network`, with no tool, not the read-only-site kind, bound to the run's profile (any, or the run's home), whose origin matches the DESTINATION exactly as the device
 * bound it (`b.pn`: the rule's host and port against the destination's, a rule with a port names that port, the scheme must agree).
 */
export function privateExceptionIndex(rec: Pick<StepRecord, 'rules' | 'saved' | 'now'>, o: Pick<OneRecord, 'cls' | 'b'>): number {
  if (o.cls.actionClass !== 'private_network') return -1
  for (const i of rec.saved) {
    const r = rec.rules[i]
    if (!r || (typeof r.expiresAt === 'number' && r.expiresAt <= rec.now)) continue // a saved Allow whose end has passed is not live (step-decide.ts decideStepRecord)
    if (r.layer === 'user' && r.readOnly !== true && (r.pAny || r.pHome) && r.source === 'user' && r.scope === 'website' && r.decision === 'allow' && r.actionClass === 'private_network' && !r.hasTool && o.b.pn[i] === true) return i
  }
  return -1
}

/**
 * Is the private-network floor of this STEP lifted by the person's own rule? True only when the record names the class at all and EVERY place it names it is an evaluation that the person's rule covers:
 * each evaluation whose class is `private_network` is excepted, and no evaluation is asked "as" the class while reading as another one (the row of another class: strict).
 */
export function privateFloorLifted(rec: StepRecord): boolean {
  const named = [rec.main, ...rec.also] // the evaluations that carry the class they were asked as
  const ones = [...named.map((e) => e.one), ...(rec.main.cart ? [rec.main.cart.one] : [])]
  const pn = ones.filter((o) => o.cls.actionClass === 'private_network')
  if (pn.length === 0) return false
  if (!pn.every((o) => privateExceptionIndex(rec, o) >= 0)) return false
  return named.every((e) => e.inClass !== 'private_network' || e.one.cls.actionClass === 'private_network')
}

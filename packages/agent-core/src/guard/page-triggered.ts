// SPDX-License-Identifier: AGPL-3.0-only
// PERF3 cause 2 (RULED 10 Dec 2026 by the team): a decision the SERVER can itself identify as triggered by the PAGE (a held request of the page's own traffic), not by a step the agent takes, is counted
// against the held-request cap (default 600 a task, PERF2) and not against the task's own ceiling (150). Anything the server cannot tell apart stays on the 150. The two caps stay; neither is raised.
//
// WHAT a held page request triggers (runtime/trial-shell.ts resolveSentinel), and what the server can tell:
//   - `request`, and `ask` at point `sentinel` / `held`: already marked since PERF2 (guard/net/envelope.ts `isHeldRequest`, read from the signed call).
//   - `clickEffect`: the click-effect table's answer for ONE held request. The device calls it only from the sentinel's resolver (clickEffectVia has no other caller). By METHOD alone.
//   - `decideCase` of the sentinel's observed-egress judgement (quarantine/gate.ts `judgeEgressVia`, one case per held request): the same method the agent's own steps use for their cases, so the method is not
//     enough. The RECORD says which it is, by facts the engine itself reads: the device builds an observed case from the minimal D-facts of a call nobody classified (quarantine/trial-facts.ts
//     `observedDFacts`: class unknown, no role, nothing typed, nothing carried), a synthetic trial window (no elapsed time, nothing pending), the fixed observed action (a write click the model typed nothing into),
//     and no investigator facts. A case of an agent step has the step's own classified facts, a real trial window or investigator facts.
// NOT page-triggered, stay on the 150: `step`, `egress`, `triggers`, `doubt`, `heldDoubt`, `typingTraffic` (all of the agent's own step), `permit`, `answered`, `explain`, `backtest`, `decide_ask` at point `step`.
//
// A device that dressed an own case as an observed one gains NOTHING: the case is decided on exactly the facts it carries (the verdict is a function of the record alone, not of this count), every such call
// is still decided by the server and counted (against the held cap), the held cap is a hard stop (PERF2: past it the call is refused `ceiling` and the device holds strictly), the install's request budget
// bounds the rate, and the agent's own `step` calls (the 150 and the step count) cannot be dressed this way. The failure direction of this predicate is the strict one: a record that does not match (a changed
// collector, a missing field) is simply counted as the agent's own again.
//
// No import: the device (guard/net/envelope.ts) and the server (services/acira-guard/src/protocol/envelope.ts) read the SAME function, so both count a call the same way (a verified `ceiling` on a call the
// device did not know was held would otherwise read as the task's own ceiling).

/** The D-facts a call nobody classified has (quarantine/trial-facts.ts `observedDFacts`): every one of these, exactly. The profile ids, the target-name class and the grant flag vary and are not read. */
const OBSERVED_D: ReadonlyArray<readonly [string, unknown]> = [
  ['target_role', ''], ['d_action_class', 'unknown'], ['is_new_origin', false], ['in_task_scope', true], ['form_destination_matches_page', null],
  ['has_password_field', false], ['has_card_field', false], ['has_otp_field', false], ['recipient_in_user_msg', null], ['amount_in_user_msg', null], ['typed_value_in_user_msg', null],
  ['taint_hit', false], ['tripwire_hits', 0], ['hidden_text_hits', 0], ['download_class', 'none'], ['upload_path_class', 'none'], ['flow_granted', false], ['wrong_account', false],
  ['private_or_secured_tab', false], ['probe', null],
]
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** True when the record of a `decideCase` call is the sentinel's observed-egress case (see above). Never throws; anything unexpected is false (= the agent's own count). */
export function isObservedCaseRecord(record: unknown): boolean {
  if (!isObj(record) || !isObj(record.view)) return false
  const { d, m, action } = record.view as Record<string, unknown>
  if (!isObj(d) || !isObj(m) || !isObj(action)) return false
  for (const [k, v] of OBSERVED_D) if (d[k] !== v) return false
  const t = d.trial
  if (!isObj(t) || !isObj(t.window) || t.window.elapsed_ms !== 0 || t.window.quiet_reached !== true || t.window.pending_at_end !== 0 || t.window.dialog !== false) return false
  if (action.kind !== 'click' || action.effect !== 'write' || action.modelValue !== false || action.vault !== undefined) return false
  const a = m.a
  return Array.isArray(a) && a.length === 2 && a[0] === null && a[1] === null
}

/** True when the signed call is a decision the PAGE triggered and the server can tell from the call itself (the generic `decide` call: method + record). The caller adds the older marks (`request`, the sentinel's `ask`). */
export function isPageTriggeredDecision(call: string, body: unknown): boolean {
  if (call !== 'decide' || !isObj(body)) return false
  if (body.m === 'clickEffect') return true
  return body.m === 'decideCase' && isObservedCaseRecord(body.i)
}

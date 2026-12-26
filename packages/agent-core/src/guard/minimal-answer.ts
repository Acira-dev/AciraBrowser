// SPDX-License-Identifier: AGPL-3.0-only
// SRV1, RULED 10 Dec 2026 by the team: the server returns a MINIMAL answer (services/acira-guard/src/protocol/answer-shape.ts): the fields the device reads, nothing else. Two device-side helpers:
//   - `deviceAnswerOf`: the lists the device's types still carry but nothing on the device reads (a case's `rejected` / `floorsOverridden`) are empty on arrival, so the validators keep their shape;
//     nothing here can loosen an answer (an empty list of rejected rules or overridden floors is read by nobody);
//   - `comparableOf`: the shadow mode compares the local answer and the server's on what the device may receive (an internal id is compared through its closed code, the person's own matched rules
//     only, no branch names): two answers the device cannot tell apart compare the same.

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The answer of `method` as the device's validators take it (the server sends no `rejected` / `floorsOverridden`). The same object when nothing is added. */
export function deviceAnswerOf(method: string, body: unknown): unknown {
  if (method !== 'decideCase' || !isObj(body) || body.not_moved_yet === true) return body
  if (Array.isArray(body.rejected) && Array.isArray(body.floorsOverridden)) return body
  return { ...body, rejected: Array.isArray(body.rejected) ? body.rejected : [], floorsOverridden: Array.isArray(body.floorsOverridden) ? body.floorsOverridden : [] }
}

const OWN_LAYERS = new Set(['user', 'task'])
const DROP: Readonly<Record<string, readonly string[]>> = {
  step: ['reason_class', 'tagClass', 'ruleIds', 'renewRuleIds'],
  decideCase: ['reason_class', 'rejected', 'floorsOverridden', 'ruleIds'],
  egress: ['reason_class', 'rule', 'why'], // SRV2: the fine rule never travels; the word of the sentence is the device's own (guard/calls.ts `ownWhy`)
  clickEffect: ['reason_class'],
  typingTraffic: ['reason_class'],
}
/** The branch names the device's own code reads (runtime/trial-shell.ts, runtime/dispatcher.ts): the server sends them as they are, any other one as 'rule'. */
const NAMED_WHY: Readonly<Record<string, readonly string[]>> = { clickEffect: ['approved_step'], typingTraffic: ['value_not_given', 'commit_field_value_not_given'] }

/** What the shadow mode compares of a generic answer: the fields the server may send, ids by their count (their closed codes are compared with the rest). */
export function comparableOf(method: string, v: unknown): unknown {
  if (!isObj(v)) return v
  if (method === 'explain' && Array.isArray(v.rows)) return { rows: v.rows.map((r) => (isObj(r) ? { ...r, ruleIds: undefined } : r)) }
  if (method === 'doubt' || method === 'heldDoubt') return { kind: v.kind, ...(v.kind === 'block' ? { why: v.why } : {}) }
  const drop = DROP[method]
  if (!drop) return v
  const out: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(v)) if (!drop.includes(k)) out[k] = x
  if (Array.isArray(v.ruleIds)) out.ruleCount = v.ruleIds.length
  const named = NAMED_WHY[method]
  if (named && typeof v.why === 'string') out.why = named.includes(v.why) ? v.why : 'rule'
  if (method === 'decideCase' && Array.isArray(v.matched)) out.matched = v.matched.filter((m) => isObj(m) && OWN_LAYERS.has(String(m.layer))).map((m) => ({ id: (m as { id: unknown }).id, layer: (m as { layer: unknown }).layer, decision: (m as { decision: unknown }).decision, locked: (m as { locked: unknown }).locked }))
  return out
}

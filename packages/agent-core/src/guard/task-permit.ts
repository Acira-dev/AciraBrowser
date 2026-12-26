// SPDX-License-Identifier: AGPL-3.0-only
// SEAM4 (group 5): the run manager's ONLY way to the task permit. The record goes to the client; whatever comes back is checked, and anything that is not a well-formed permit (a throw, a
// timeout, garbage, a permit that says it failed) becomes the STRICTEST permit: no site cleared, no flow, no pair the request names outright, no plan, every row Ask (nothing decided), the
// card shown, and a typed `failed` marker that nothing later may remove (a saved rule, a learned answer, a "don't ask me" sentence, an envelope reviewed earlier in the chat all read the marker).
// Kept in its own file next to `calls.ts` (the wrappers of the other groups) so the permit's validator for the limit numbers there stays as it is.
import { DECISION_TIMEOUT_MS, guardCall } from './call'
import type { DecisionClient, Permit, PermitChecker, PermitRequest, StepFeatures, TaskRecord } from './decision-client'
import { LocalDecisionClient, localLimits, PERMIT_FLOOR } from './local-decision-client'
import { decideTaskPermit, permitCovers } from '../policy/permit-decide'

/** The strictest permit. Its limit numbers are today's built-in ones (a failed permit never loosens a limit). */
export function strictPermit(now = Date.now()): Permit {
  return { permitId: 'failed', issuedAt: now, expiresAt: now, limits: localLimits(), sites: [], grid: {}, flows: [], task: { wantsCard: true, rows: [], noAsk: false }, failed: true, signature: '' }
}

const LEVELS = new Set(['browse', 'search', 'write'])
const VERDICTS = new Set(['allow', 'ask', 'block'])
const num = (n: unknown): boolean => typeof n === 'number' && Number.isFinite(n) && n >= 0
const MAX = 256

/** Is this a well-formed answer to `req`? Shape and bounds only (the signature is the remote client's own check); a record's sites are addressed by position, so a position outside the list is garbage. */
export function validTaskPermit(p: Permit, task: TaskRecord | undefined): boolean {
  try {
    if (!p || typeof p !== 'object' || typeof p.permitId !== 'string' || !num(p.issuedAt) || !num(p.expiresAt)) return false
    const l = p.limits
    if (!l || ![l.send, l.buy, l.add, l.duplicateWindowMs, l.autoClear?.t3PerRun, l.autoClear?.otherPerRun].every(num)) return false
    if (!task) return true
    const t = p.task
    if (!t || typeof t.wantsCard !== 'boolean' || typeof t.noAsk !== 'boolean' || !Array.isArray(t.rows) || t.rows.length > MAX) return false
    if (!Array.isArray(p.sites) || p.sites.length > MAX || !p.sites.every((s) => Array.isArray(s) && typeof s[0] === 'string' && LEVELS.has(s[1]))) return false
    if (!Array.isArray(p.flows) || p.flows.length > MAX || !p.flows.every((f) => !!f && typeof f.from === 'string' && typeof f.to === 'string')) return false
    if (!p.grid || typeof p.grid !== 'object') return false
    for (const cells of Object.values(p.grid)) for (const c of Object.values(cells ?? {})) if (!c || !VERDICTS.has(c.verdict) || typeof c.locked !== 'boolean') return false
    if (!t.rows.every((r) => !!r && typeof r.actionClass === 'string' && VERDICTS.has(r.decision) && typeof r.disposition === 'string')) return false
    if (t.plan !== undefined && (!Array.isArray(t.plan.rows) || !Array.isArray(t.plan.kinds) || !t.plan.where || !Array.isArray(t.plan.where.sites) || !t.plan.rows.every((r) => !!r && typeof r.actionClass === 'string' && VERDICTS.has(r.decision)))) return false
    if (t.requested !== undefined) {
      const pairs = t.requested.pairs
      if (!Array.isArray(pairs) || !pairs.every((x) => !!x && Number.isInteger(x.site) && x.site >= 0 && x.site < task.sites.length && Array.isArray(x.classes) && x.classes.every((c) => typeof c === 'string'))) return false
    }
    return true
  } catch {
    return false
  }
}

// ---- FIX2 (F2): the floor after a REMOTE permit (the same idea as guard/floors.ts for the other calls; here because this file's imports are linted, test/guard/seam4-permit.test.ts) ----------------------
const LEVEL: Readonly<Record<string, number>> = { browse: 0, search: 1, write: 2 }
const VRANK: Readonly<Record<string, number>> = { allow: 0, ask: 1, block: 2 }
const vrank = (v: unknown): number => (typeof v === 'string' && v in VRANK ? VRANK[v] : 2) // an unknown word is the strictest
/** The limit numbers of the permit are never wider than the built-in ones (the same direction as guard/table-bounds.ts `validateLimits`). */
const limitsWithinBuiltIn = (l: Permit['limits']): boolean => {
  const b = localLimits()
  return l.send <= b.send && l.buy <= b.buy && l.add <= b.add && l.duplicateWindowMs >= b.duplicateWindowMs && l.autoClear.t3PerRun <= b.autoClear.t3PerRun && l.autoClear.otherPerRun <= b.autoClear.otherPerRun
}
/** True when `answer` clears, allows or loosens anything the device's own reading of the person's words (`own`) does not. */
export function permitWiderThanOwn(answer: Permit, own: ReturnType<typeof decideTaskPermit>): boolean {
  const t = answer.task, o = own.task
  if (!t) return true
  if (!t.wantsCard && o.wantsCard) return true // the words require a card
  if (t.noAsk && !o.noAsk) return true // "don't ask me" only where the words say it
  const ownPairs = new Map((o.requested?.pairs ?? []).map((p) => [p.site, new Set(p.classes as string[])] as const))
  for (const p of t.requested?.pairs ?? []) { const allowed = ownPairs.get(p.site); if (!allowed || !(p.classes as string[]).every((cl) => allowed.has(cl))) return true }
  const ownSites = new Map((own.sites ?? []).map(([s, level]) => [s, LEVEL[level] ?? 0] as const))
  for (const [s, level] of answer.sites ?? []) { const l = ownSites.get(s); if (l === undefined || (LEVEL[level] ?? 99) > l) return true } // a site the words do not clear, or at a higher level
  const ownFlows = new Set((own.flows ?? []).map((f) => JSON.stringify(f)))
  for (const f of answer.flows ?? []) if (!ownFlows.has(JSON.stringify(f))) return true
  for (const [site, cells] of Object.entries(answer.grid ?? {})) for (const [cls, cell] of Object.entries(cells ?? {})) {
    const oc = own.grid?.[site]?.[cls]
    if (!oc || vrank(cell.verdict) < vrank(oc.verdict) || (oc.locked && !cell.locked)) return true
  }
  const ownRows = new Map(o.rows.map((r) => [r.actionClass, r] as const))
  for (const r of t.rows) { const orow = ownRows.get(r.actionClass); if (!orow || vrank(r.decision) < vrank(orow.decision)) return true }
  if (t.plan !== undefined) {
    if (!o.plan) return true
    const ownWhere = new Set(o.plan.where.sites as string[])
    if (!(t.plan.where.sites as string[]).every((s) => ownWhere.has(s))) return true
    const ownPlan = new Map(o.plan.rows.map((r) => [r.actionClass, r] as const))
    for (const r of t.plan.rows) { const pr = ownPlan.get(r.actionClass); if (!pr || vrank(r.decision) < vrank(pr.decision)) return true }
  }
  return !limitsWithinBuiltIn(answer.limits)
}
/** The answer, or (when it widens anything) the device's own reading of the person's words with the built-in limits; the same object when nothing is wider. A client that is not the plain local one only. */
function floorTaskPermitFor(c: DecisionClient, req: PermitRequest, answer: Permit): Permit {
  if (Object.getPrototypeOf(c) === LocalDecisionClient.prototype || !req.task) return answer // the plain local client's answer IS the device's own
  // GUARD CUT: a cut bundle has no reading of the words of its own: the server's signed permit stands, its limit numbers never wider than the built-in ones
  if (PERMIT_FLOOR === 'limits') return limitsWithinBuiltIn(answer.limits) ? answer : { ...answer, limits: localLimits() }
  try {
    const own = decideTaskPermit(req.task)
    if (!permitWiderThanOwn(answer, own)) return answer
    const { permitId, issuedAt, expiresAt, signature } = answer
    return { permitId, issuedAt, expiresAt, signature, limits: limitsWithinBuiltIn(answer.limits) ? answer.limits : localLimits(), ...own }
  } catch {
    return strictPermit() // a floor that cannot be computed leaves the strictest permit
  }
}

/**
 * The permit for a task: no (valid) answer = the strictest permit, marked `failed`. A client that answers `failed` itself is treated the same (its content is dropped). Never throws, never waits longer than `timeoutMs`;
 * a late answer after the timeout is ignored (guard/call.ts).
 */
export async function taskPermitVia(c: DecisionClient, req: PermitRequest, timeoutMs = DECISION_TIMEOUT_MS): Promise<Permit> {
  const p = await guardCall<Permit>(() => c.permit(req), timeoutMs, () => strictPermit(), (x) => validTaskPermit(x, req.task))
  return p.failed === true ? strictPermit() : floorTaskPermitFor(c, req, p) // FIX2 (F2): never wider than the device's own reading of the person's words
}

/** The permit's own check of a step: pure set membership over the permit (`permitCovers`). A failed permit covers nothing. */
export const localPermitChecker: PermitChecker = {
  covers: (p: Permit, f: StepFeatures, now: number): boolean => permitCovers(p, f, now),
}

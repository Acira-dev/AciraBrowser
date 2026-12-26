// SPDX-License-Identifier: AGPL-3.0-only
// AWAY2 (REAL39, tv06): cards with the away rule id (`guard.away`, "Acira's safety check hit an error") came long after the connection was back. The device cannot tell from its record WHICH failure made a decision
// fail closed on a live connection (a call that timed out under load, a refusal, an answer that did not verify, a full line, a connection that was closed ...). This keeps ONE content-free code per failure and
// a count per task, for the run's receipt (`guardAway.why`), so the next real run names it. Codes only: a typed reason of the call (the connection's own failure words), `timeout`, `invalid` or `error`;
// never a message, an address, a header, a token or a value.
const MAX_CODES = 24
const byTask = new Map<string, Map<string, number>>()

/** The code of one fail-closed decision: the typed reason of the call when it has one, else the kind of failure. */
export function failReasonCode(why: 'error' | 'timeout' | 'invalid', err?: unknown): string {
  if (why === 'timeout') return 'timeout'
  if (why === 'invalid') return 'invalid'
  const r = (err as { reason?: unknown } | null | undefined)?.reason
  return typeof r === 'string' && /^[a-z0-9_:]{1,32}$/.test(r) ? r : 'error'
}

export function noteFailReason(taskId: string | undefined, code: string): void {
  if (!taskId) return
  let m = byTask.get(taskId)
  if (!m) { if (byTask.size >= 200) return; byTask.set(taskId, (m = new Map())) }
  if (!m.has(code) && m.size >= MAX_CODES) return
  m.set(code, (m.get(code) ?? 0) + 1)
}

/** Read once, at the end of the run (like the away counts). */
export function takeFailReasons(taskId: string): Record<string, number> | undefined {
  const m = byTask.get(taskId)
  byTask.delete(taskId)
  return m && m.size > 0 ? Object.fromEntries(m) : undefined
}

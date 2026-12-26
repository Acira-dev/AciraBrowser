// SPDX-License-Identifier: AGPL-3.0-only
// CREDIT1 (device side): the additive credit fields the decision server and the accounts may send, read STRICTLY. A field that is absent or does not fit is "unknown" (the device then shows what it showed before: tasks),
// never a guess. Nothing here decides anything: no step is ever allowed or refused for lack of credits on this side; the server does that, with the word `ceiling` that every build already handles.

/** What the end of a task says it cost: `task` = credits charged to the task, `left` = what the account has left (may be below 0 after a run-out: the overdraft is forgiven at the period end), `out` = the credits ran out during it. */
export interface GuardCredits { task: number; left: number; out?: true; /** LIM1 D: of `task`, the credits that came from the buffer a running task may use once the month's credits are gone (the server decides and counts it; owed from the next period). Absent = none. */ buf?: number; /** counts of the task's steps by kind (display only) */ kinds?: { look: number; change: number; commit: number } }

const whole = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max

/** The `credits` of an `end_task` answer body (the server's signed receipt is checked apart; this field is display only). */
export function parseEndCredits(body: unknown): GuardCredits | undefined {
  const c = (body as { credits?: unknown } | null | undefined)?.credits
  if (!c || typeof c !== 'object' || Array.isArray(c)) return undefined
  const o = c as Record<string, unknown>
  if (!whole(o.task, 0, 100_000) || !whole(o.left, -1_000_000, 100_000_000)) return undefined
  const k = o.kinds as Record<string, unknown> | undefined
  const kinds = k && typeof k === 'object' && whole(k.look, 0, 100_000) && whole(k.change, 0, 100_000) && whole(k.commit, 0, 100_000) ? { look: k.look, change: k.change, commit: k.commit } : undefined
  const buf = whole(o.buf, 1, 100_000) && o.buf <= o.task ? o.buf : undefined // never more than the task cost; anything else is not read
  return { task: o.task, left: o.left, ...(o.out === true || o.out === 1 ? { out: true as const } : {}), ...(buf !== undefined ? { buf } : {}), ...(kinds ? { kinds } : {}) }
}

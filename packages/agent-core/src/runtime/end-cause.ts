// SPDX-License-Identifier: AGPL-3.0-only
// STOP1 (RULED 14 Dec 2026, the team; the founder's real run "stopped in its place" with nobody pressing Stop): who ended a run, as ONE fixed code.
// A run reads "Stopped" only when the PERSON pressed Stop (the panel, the page pill, the takeover bar, the keyboard, the phone). Every other end of the same
// path (the safety server's decision ceiling, credits, a refused answer, the kill switch, the network service restarting, a question nobody answered) used to
// reach the panel as the same bare "stopped" with no reason on the final state event, so the thread said "Stopped · nothing was submitted" and nothing else.
// Pure and content-free: the code is a closed-shape word (letters, digits, underscore), never a sentence, never page text.

/** Reasons that are the person's own doing (their Stop, or an action of theirs that ends their runs): the end reads "Stopped" and offers Resume, as before. */
const PERSON_REASONS: ReadonlySet<string> = new Set(['user', 'phone', 'chat_deleted', 'signed_out', 'shutdown'])

/**
 * ASK3 (RULED 14 Dec 2026): the words the state line uses for what a run is WAITING on (a question, a safety check, a task card, a hand-over). They name what was pending, never who ended the run: a Stop pressed during
 * any of them is the person's Stop and reads "Stopped", whatever was pending.
 */
const PENDING_WORDS: ReadonlySet<string> = new Set(['approval', 'quarantine', 'rules', 'takeover', 'user_control', 'awaiting_approval', 'awaiting_rules', 'quarantined'])

/**
 * The fixed code of a stop that was NOT the person's: undefined for the person's own Stop (and for a stop with no reason: the plain Stop). `kill:<source>` is one code, `kill`
 * (the source is not part of the code). Any other reason is reduced to lower-case letters, digits and underscores, at most 40 characters.
 */
export function systemEndCode(reason: string | undefined): string | undefined {
  if (reason === undefined || reason === '' || PERSON_REASONS.has(reason) || PENDING_WORDS.has(reason)) return undefined
  if (reason.startsWith('kill:') || reason === 'kill') return 'kill'
  const code = reason.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40)
  return code === '' ? 'system' : code
}

/** Who ended a run that stopped: the person, or Acira (a system code says which). Stored on the run's row next to its end state. */
export function endedByOf(reason: string | undefined): { endedBy: 'person' } | { endedBy: 'acira'; endCode: string } {
  const code = systemEndCode(reason)
  return code === undefined ? { endedBy: 'person' } : { endedBy: 'acira', endCode: code }
}

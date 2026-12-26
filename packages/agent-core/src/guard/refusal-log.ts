// SPDX-License-Identifier: AGPL-3.0-only
// FIX9 (E2E1 OURS-2, loud): when the guard server REFUSES a record as malformed (the verified answer `refused`), or the device's own typed-facts guard refuses to send it (`not_typed`), the step ends up
// asked or blocked exactly like any other strict answer, and nothing said WHY: a card rule id the schema refuses made every later step of a task ask or block, and it looked like an ordinary
// strict decision. The refusal is now recorded distinctly: one log line the first time (and every 100th time) naming the RECORD KIND and the FAILING FIELD CLASS (the schema path with the list
// positions made `*`: `rules.*.id`), and a tally the tests and the support bundle read. The device finds the field by validating the record against the same schema the server uses
// (guard/record-schemas.ts); when the device's schema agrees with the record, the class is `(server only)` (the server's schema is newer or differs: itself worth knowing). Nothing of the record's CONTENT is
// logged or counted: a method name from the closed table and a field path from the schema.
import { parseRecord } from './record-schemas'
import { noteRecordRefused } from './telemetry/observer' // TELEM9 (D)

const tally = { total: 0, byRecord: new Map<string, number>() }

/** `rules.6.id` -> `rules.*.id` (a list position is not a field class). */
export const fieldClassOf = (path: string): string => path.split('.').map((p) => (/^[0-9]+$/.test(p) ? '*' : p)).join('.')

/**
 * Record one refused record. `kind` = the decision method (`step`, `permit`, `decideCase`...), `record` = the typed record that was sent (or about to be). Returns the failing field class.
 * Never throws.
 */
export function noteRefusedRecord(kind: string, record: unknown, why: 'refused' | 'not_typed', log: (line: string) => void = (l) => console.warn(l)): string {
  let field = '(server only)'
  try {
    const r = parseRecord(kind, record)
    if (!r.ok) field = fieldClassOf(r.path)
  } catch {
    field = '(unreadable)'
  }
  const key = `${kind}:${field}`
  const n = (tally.byRecord.get(key) ?? 0) + 1
  tally.byRecord.set(key, n)
  tally.total++
  try { noteRecordRefused() } catch { /* a note never breaks a decision */ }
  if (n === 1 || n % 100 === 0) {
    try {
      log(`[acira] guard: the server refused a "${kind}" record as malformed (${why}; failing field: ${field}; seen ${n} time${n === 1 ? '' : 's'}). Every later decision of this kind that carries it is asked or blocked.`)
    } catch {
      /* a log sink never breaks a decision */
    }
  }
  return field
}

/** The tally: how many records were refused as malformed, per `<kind>:<field class>`. Counts only. */
export const refusedRecordTally = (): { total: number; byRecord: Record<string, number> } => ({ total: tally.total, byRecord: Object.fromEntries(tally.byRecord) })

export function resetRefusedRecordTally(): void {
  tally.total = 0
  tally.byRecord.clear()
}

// SPDX-License-Identifier: AGPL-3.0-only
// CUT2A: DISPLAY data the server delivered, for the pages that show the person what applies (the rules page's default rows, the audit list's shipped decisions) in a cut build,
// where Acira's default rows are not on the device. Source: the "everywhere" row of the newest task permit's grid (`Permit.grid['*']`: kind of action -> verdict + locked, decided by
// the server). Class and verdict only: no precedence, no rule ids. A failed (strictest) permit delivers nothing; a malformed cell is dropped; at most 64 classes.
// The uncut development build never reads this (policy/defaults.ts has the rows); guard/cut/defaults.cut.ts does.
import type { Permit } from './decision-client'

export interface DeliveredCell {
  verdict: 'allow' | 'ask' | 'block'
  locked: boolean
}

const MAX_CLASSES = 64
const VERDICTS: ReadonlySet<string> = new Set(['allow', 'ask', 'block'])
let delivered: ReadonlyMap<string, DeliveredCell> | undefined

/** Keeps the "everywhere" row of a server permit's grid as display data (called where a task's permit arrives). Never throws. */
export function adoptDeliveredGrid(p: Pick<Permit, 'grid' | 'failed'> | undefined, posture?: string): void {
  try {
    // GUARD RULES7 (ruling 13 Dec 2026): the Rules page shows the PERSON's own defaults; the grid of a run whose posture was narrowed for that run (read-only skill / schedule / outside-app lease)
    // is never adopted, the grid adopted before stays. The run itself still decides with its own permit.
    if (posture === 'read_only') return
    if (!p || p.failed === true) return
    const row = p.grid?.['*']
    if (!row || typeof row !== 'object') return
    const out = new Map<string, DeliveredCell>()
    for (const [cls, cell] of Object.entries(row)) {
      if (out.size >= MAX_CLASSES) break
      if (!/^[a-z_]{1,40}$/.test(cls) || !cell || typeof cell !== 'object') continue
      const c = cell as { verdict?: unknown; locked?: unknown }
      if (typeof c.verdict !== 'string' || !VERDICTS.has(c.verdict) || typeof c.locked !== 'boolean') continue
      out.set(cls, Object.freeze({ verdict: c.verdict as DeliveredCell['verdict'], locked: c.locked }))
    }
    if (out.size > 0) delivered = out
  } catch {
    /* display data: a bad answer shows nothing */
  }
}

// GUARD RULES8: the cells of the taskless defaults view (guard/defaults-view.ts: no saved rule in its record) are Acira's own defaults; a task permit's grid is built WITH the person's saved rules, so a Block
// the person set by hand comes back in it as a locked cell. The Rules page's default column reads the clean cells first (a lock there means a floor or an organisation rule, never the person's own rule).
let clean: ReadonlyMap<string, DeliveredCell> | undefined
export function adoptCleanGrid(cells: Record<string, { verdict: string; locked: boolean }>): void {
  const out = new Map<string, DeliveredCell>()
  for (const [cls, c] of Object.entries(cells)) if (/^[a-z_]{1,40}$/.test(cls) && VERDICTS.has(c.verdict) && typeof c.locked === 'boolean') out.set(cls, Object.freeze({ verdict: c.verdict as DeliveredCell['verdict'], locked: c.locked }))
  if (out.size > 0) clean = out
}
export function cleanGrid(): ReadonlyMap<string, DeliveredCell> | undefined {
  return clean
}

// GUARD RULES11: the page never shows a row looser or more editable than what is enforced. Per row it shows the STRICTER of the clean cell and the last delivered (permit) cell, except where the stricter one is
// explained by the person's own General Ask / Block (their own rule comes back inside a permit grid as a locked cell: it stays editable, RULES8). If a refresh of the clean cells fails, or an organisation rule arrives
// later, the delivered lock therefore still shows.
let ownClasses: () => ReadonlySet<string> = () => new Set()
export function setPersonOwnClasses(f: () => ReadonlySet<string>): void { ownClasses = f }
const RANKV: Record<string, number> = { allow: 0, ask: 1, block: 2 }
const cellRank = (c: DeliveredCell): number => RANKV[c.verdict]! * 2 + (c.locked ? 1 : 0)
export function pageGrid(): ReadonlyMap<string, DeliveredCell> | undefined {
  if (!clean) return delivered
  if (!delivered) return clean
  const own = ownClasses()
  const out = new Map(clean)
  for (const [cls, d] of delivered) {
    const c = clean.get(cls)
    if (!c || (cellRank(d) > cellRank(c) && !own.has(cls))) out.set(cls, d)
  }
  return out
}

/** The delivered cells (kind of action -> verdict), or undefined when no server permit delivered any. */
export function deliveredGrid(): ReadonlyMap<string, DeliveredCell> | undefined {
  return delivered
}

/** Sign-out / account switch (compose.ts), and tests. */
export function resetDeliveredGrid(): void {
  delivered = undefined
  clean = undefined
}

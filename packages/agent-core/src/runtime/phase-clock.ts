// SPDX-License-Identifier: AGPL-3.0-only
// SPEED5 PHASES: where the time of one step goes, in numbers only. `mark(label)` books the time since the previous mark to `label` (the phase that has just ended). The record is
// a few closed labels with whole milliseconds: never a page word, an address or a value. It only measures: no decision, wait or order reads it.

export class PhaseClock {
  private last: number
  private readonly ms = new Map<string, number>()

  constructor(
    private readonly now: () => number,
    start: number,
  ) {
    this.last = start
  }

  /** The time since the previous mark belongs to `label` (the same label twice adds up). Labels are fixed words in the code, cut to 24 characters. */
  mark(label: string): void {
    const t = this.now()
    const key = label.slice(0, 24)
    this.ms.set(key, (this.ms.get(key) ?? 0) + Math.max(0, t - this.last))
    this.last = t
  }

  /** The phases that took at least 5 ms, longest first, at most 16 (the rest is one `other`); undefined when nothing was marked. */
  record(): Record<string, number> | undefined {
    const rows = [...this.ms.entries()].map(([k, v]) => [k, Math.round(v)] as const).filter(([, v]) => v >= 5).sort((a, b) => b[1] - a[1])
    if (rows.length === 0) return undefined
    const out: Record<string, number> = {}
    for (const [k, v] of rows.slice(0, 15)) out[k] = v
    const rest = rows.slice(15).reduce((s, [, v]) => s + v, 0)
    if (rest > 0) out.other = rest
    return out
  }
}

// SPDX-License-Identifier: AGPL-3.0-only
// Local civil time, behind a tiny interface so next-run math is testable with a fake clock and a fixed zone.

export interface CivilDate {
  y: number
  /** 1-12 */
  mo: number
  d: number
}

export interface LocalParts extends CivilDate {
  h: number
  mi: number
  /** 0 = Sunday .. 6 = Saturday */
  dow: number
}

export interface TimeZoneLike {
  parts(ms: number): LocalParts
  /** Epoch ms of a local civil time (spring-forward gaps resolve to the next valid time). */
  toMs(y: number, mo: number, d: number, h: number, mi: number): number
}

/** The machine's local zone (DST-aware through Date). */
export const systemTz: TimeZoneLike = {
  parts(ms) {
    const dt = new Date(ms)
    return { y: dt.getFullYear(), mo: dt.getMonth() + 1, d: dt.getDate(), h: dt.getHours(), mi: dt.getMinutes(), dow: dt.getDay() }
  },
  toMs(y, mo, d, h, mi) {
    return new Date(y, mo - 1, d, h, mi, 0, 0).getTime()
  },
}

/** A fixed UTC offset (minutes east of UTC). For tests. */
export function fixedOffsetTz(offsetMinutes: number): TimeZoneLike {
  return {
    parts(ms) {
      const dt = new Date(ms + offsetMinutes * 60_000)
      return { y: dt.getUTCFullYear(), mo: dt.getUTCMonth() + 1, d: dt.getUTCDate(), h: dt.getUTCHours(), mi: dt.getUTCMinutes(), dow: dt.getUTCDay() }
    },
    toMs(y, mo, d, h, mi) {
      return Date.UTC(y, mo - 1, d, h, mi, 0, 0) - offsetMinutes * 60_000
    },
  }
}

/** Pure calendar arithmetic (no zone involved). */
export function addDays(date: CivilDate, n: number): CivilDate & { dow: number } {
  const t = new Date(Date.UTC(date.y, date.mo - 1, date.d + n))
  return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate(), dow: t.getUTCDay() }
}

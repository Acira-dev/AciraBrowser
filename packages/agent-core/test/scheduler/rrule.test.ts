// SPDX-License-Identifier: AGPL-3.0-only
// Next-run math with a fixed zone (UTC+2) and a fake clock: DST-free and machine-independent.
import { describe, expect, it } from 'vitest'
import { describeSpec, formatRrule, nextRunAfter, parseRrule, type ScheduleSpec } from '../../src/scheduler/rrule'
import { fixedOffsetTz, systemTz } from '../../src/scheduler/time'

const tz = fixedOffsetTz(120) // local = UTC+2
/** Local civil time -> epoch ms in that zone. */
const L = (y: number, mo: number, d: number, h = 0, mi = 0) => tz.toMs(y, mo, d, h, mi)
const fmt = (ms: number | undefined) => {
  if (ms === undefined) return undefined
  const p = tz.parts(ms)
  return `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')} ${String(p.h).padStart(2, '0')}:${String(p.mi).padStart(2, '0')} dow${p.dow}`
}

describe('rrule round trip', () => {
  const specs: ScheduleSpec[] = [
    { kind: 'daily', hour: 8, minute: 0 },
    { kind: 'weekdays', hour: 8, minute: 30 },
    { kind: 'weekly', day: 1, hour: 9, minute: 5 },
    { kind: 'weekly', day: 0, hour: 23, minute: 59 },
    { kind: 'hourly', every: 3, minute: 15 },
    { kind: 'once', date: { y: 2026, mo: 12, d: 24 }, hour: 7, minute: 0 },
  ]
  it('formats and parses every kind', () => {
    for (const s of specs) expect(parseRrule(formatRrule(s))).toEqual(s)
    expect(formatRrule({ kind: 'weekdays', hour: 8, minute: 0 })).toBe('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=0')
  })
  it('rejects what it does not understand instead of guessing', () => {
    for (const bad of ['', 'FREQ=MONTHLY;BYHOUR=8', 'FREQ=DAILY', 'FREQ=DAILY;BYHOUR=25', 'FREQ=DAILY;BYHOUR=8;COUNT=3', 'FREQ=WEEKLY;BYDAY=MO,WE;BYHOUR=8', 'FREQ=HOURLY;INTERVAL=5', 'FREQ=ONCE;BYDATE=20261340;BYHOUR=1;BYMINUTE=0', 'FREQ=DAILY;BYHOUR=8;BYHOUR=9']) {
      expect(parseRrule(bad), bad).toBeUndefined()
    }
    expect(() => formatRrule({ kind: 'hourly', every: 5, minute: 0 })).toThrow()
  })
  it('describes in plain words', () => {
    expect(describeSpec({ kind: 'weekdays', hour: 8, minute: 0 })).toBe('Every weekday at 08:00')
    expect(describeSpec({ kind: 'weekly', day: 5, hour: 17, minute: 30 })).toBe('Every Friday at 17:30')
    expect(describeSpec({ kind: 'hourly', every: 1, minute: 0 })).toBe('Every hour at :00')
  })
})

describe('nextRunAfter', () => {
  it('daily: today if still ahead, tomorrow if passed, strictly after', () => {
    const s: ScheduleSpec = { kind: 'daily', hour: 8, minute: 0 }
    expect(fmt(nextRunAfter(s, L(2026, 11, 16, 7, 59), tz))).toBe('2026-11-16 08:00 dow1')
    expect(fmt(nextRunAfter(s, L(2026, 11, 16, 8, 0), tz))).toBe('2026-11-17 08:00 dow2')
    expect(fmt(nextRunAfter(s, L(2026, 11, 16, 20, 0), tz))).toBe('2026-11-17 08:00 dow2')
  })
  it('daily crosses month and year ends', () => {
    const s: ScheduleSpec = { kind: 'daily', hour: 0, minute: 30 }
    expect(fmt(nextRunAfter(s, L(2026, 12, 31, 1, 0), tz))).toBe('2027-01-01 00:30 dow5')
    expect(fmt(nextRunAfter({ kind: 'daily', hour: 6, minute: 0 }, L(2028, 2, 28, 7, 0), tz))).toBe('2028-02-29 06:00 dow2')
  })
  it('weekdays skip the weekend (Fri evening -> Mon morning)', () => {
    const s: ScheduleSpec = { kind: 'weekdays', hour: 8, minute: 0 }
    // 2026-11-20 is a Friday
    expect(fmt(nextRunAfter(s, L(2026, 11, 20, 9, 0), tz))).toBe('2026-11-23 08:00 dow1')
    expect(fmt(nextRunAfter(s, L(2026, 11, 21, 12, 0), tz))).toBe('2026-11-23 08:00 dow1')
    expect(fmt(nextRunAfter(s, L(2026, 11, 22, 12, 0), tz))).toBe('2026-11-23 08:00 dow1')
    expect(fmt(nextRunAfter(s, L(2026, 11, 23, 7, 0), tz))).toBe('2026-11-23 08:00 dow1')
  })
  it('weekly: the named day only', () => {
    const wed: ScheduleSpec = { kind: 'weekly', day: 3, hour: 9, minute: 30 }
    expect(fmt(nextRunAfter(wed, L(2026, 11, 16, 10, 0), tz))).toBe('2026-11-18 09:30 dow3')
    expect(fmt(nextRunAfter(wed, L(2026, 11, 18, 9, 30), tz))).toBe('2026-11-25 09:30 dow3')
    expect(fmt(nextRunAfter(wed, L(2026, 11, 18, 9, 29), tz))).toBe('2026-11-18 09:30 dow3')
  })
  it('hourly: every n hours from 00:00 at the minute, rolling over midnight', () => {
    const s: ScheduleSpec = { kind: 'hourly', every: 6, minute: 15 }
    expect(fmt(nextRunAfter(s, L(2026, 11, 16, 7, 0), tz))).toBe('2026-11-16 12:15 dow1')
    expect(fmt(nextRunAfter(s, L(2026, 11, 16, 12, 15), tz))).toBe('2026-11-16 18:15 dow1')
    expect(fmt(nextRunAfter(s, L(2026, 11, 16, 18, 15), tz))).toBe('2026-11-17 00:15 dow2')
    expect(fmt(nextRunAfter({ kind: 'hourly', every: 1, minute: 0 }, L(2026, 11, 16, 23, 0), tz))).toBe('2026-11-17 00:00 dow2')
  })
  it('once: the instant if ahead, undefined after', () => {
    const s: ScheduleSpec = { kind: 'once', date: { y: 2026, mo: 12, d: 24 }, hour: 7, minute: 0 }
    expect(fmt(nextRunAfter(s, L(2026, 11, 16, 7, 0), tz))).toBe('2026-12-24 07:00 dow4')
    expect(nextRunAfter(s, L(2026, 12, 24, 7, 0), tz)).toBeUndefined()
    expect(nextRunAfter(s, L(2027, 1, 1), tz)).toBeUndefined()
  })
  it('uses the zone, not UTC: 08:00 at UTC+2 is 06:00Z', () => {
    const ms = nextRunAfter({ kind: 'daily', hour: 8, minute: 0 }, Date.UTC(2026, 10, 16, 5, 0), tz)!
    expect(new Date(ms).toISOString()).toBe('2026-11-16T06:00:00.000Z')
  })
  it('works in the machine zone too (monotonic, lands on the requested wall time)', () => {
    const after = Date.UTC(2026, 10, 16, 12, 0)
    const ms = nextRunAfter({ kind: 'daily', hour: 8, minute: 0 }, after, systemTz)!
    expect(ms).toBeGreaterThan(after)
    expect(ms - after).toBeLessThanOrEqual(25 * 3600_000)
    const p = systemTz.parts(ms)
    expect([p.h, p.mi]).toEqual([8, 0])
  })
})

import { describe, expect, test } from 'vitest'
import { normalizeTemporalValue } from '../../src/cdp/input/temporal'

describe('normalizeTemporalValue', () => {
  test('date', () => {
    expect(normalizeTemporalValue('date', '2026-03-14')).toBe('2026-03-14')
    expect(normalizeTemporalValue('date', '2026/3/4')).toBe('2026-03-04')
    expect(normalizeTemporalValue('date', ' 2026.03.14 ')).toBe('2026-03-14')
    for (const bad of ['03/14/2026', 'tomorrow', '2026-13-01', '2026-03-32', '']) {
      expect(normalizeTemporalValue('date', bad), bad).toBeUndefined()
    }
  })

  test('time: 24h, 12h with meridiem, seconds', () => {
    expect(normalizeTemporalValue('time', '18:30')).toBe('18:30')
    expect(normalizeTemporalValue('time', '6:30 PM')).toBe('18:30')
    expect(normalizeTemporalValue('time', '6:30pm')).toBe('18:30')
    expect(normalizeTemporalValue('time', '12:05 am')).toBe('00:05')
    expect(normalizeTemporalValue('time', '12:05 PM')).toBe('12:05')
    expect(normalizeTemporalValue('time', '7 PM')).toBe('19:00')
    expect(normalizeTemporalValue('time', '09:15:30')).toBe('09:15:30')
    for (const bad of ['25:00', '12:60', '13:00 PM', 'noon', '']) {
      expect(normalizeTemporalValue('time', bad), bad).toBeUndefined()
    }
  })

  test('datetime-local accepts T or a space, normalises both halves', () => {
    expect(normalizeTemporalValue('datetime-local', '2026-03-14T18:30')).toBe('2026-03-14T18:30')
    expect(normalizeTemporalValue('datetime-local', '2026-03-14 6:30 PM')).toBe('2026-03-14T18:30')
    expect(normalizeTemporalValue('datetime-local', '2026-03-14')).toBeUndefined()
    expect(normalizeTemporalValue('datetime-local', '18:30')).toBeUndefined()
  })

  test('month and week', () => {
    expect(normalizeTemporalValue('month', '2026-3')).toBe('2026-03')
    expect(normalizeTemporalValue('month', '2026-13')).toBeUndefined()
    expect(normalizeTemporalValue('week', '2026-W11')).toBe('2026-W11')
    expect(normalizeTemporalValue('week', '2026w5')).toBe('2026-W05')
    expect(normalizeTemporalValue('week', '2026-W54')).toBeUndefined()
  })
})

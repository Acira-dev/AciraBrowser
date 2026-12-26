// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { addDays, addMinutes, addMonths, readDate, readMinute, readTime, showDate, showHours, showMinute, showTime, turnMinute } from './dateTimeWords'

const today = new Date(2026, 11, 24, 12) // Thu 24 Dec 2026

describe('the house date and time fields: shown in the language, typed forgivingly', () => {
  it('a time is shown as the language writes it', () => {
    expect(showTime('08:00', 'en-US')).toMatch(/^8:00\s?AM$/)
    expect(showTime('20:30', 'de')).toBe('20:30')
    expect(showTime('7:5', 'en')).toBe('7:5') // not a value: left as it is
  })
  it('a typed time is read: an hour, hhmm, a separator, before or after noon (the language\'s words too)', () => {
    expect(readTime('8', 'en')).toBe('08:00')
    expect(readTime('830', 'en')).toBe('08:30')
    expect(readTime('8:30 pm', 'en')).toBe('20:30')
    expect(readTime('12 am', 'en')).toBe('00:00')
    expect(readTime('12pm', 'en')).toBe('12:00')
    expect(readTime('20.30', 'de')).toBe('20:30')
    expect(readTime('8h05', 'fr')).toBe('08:05')
    expect(readTime(showTime('21:15', 'en-US'), 'en-US')).toBe('21:15')
    for (const bad of ['', '25:00', '8:75', '13 pm', 'soon']) expect(readTime(bad, 'en'), bad).toBeNull()
  })
  it('the minute alone, in every language of the app: a plain number, no clock time, and what is shown is read back', () => {
    for (const locale of ['en', 'de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'ja', 'ko', 'zh-CN', 'tr', 'hi', 'ar', 'ar-EG', 'hi-u-nu-deva']) {
      expect(showMinute('00:05', locale), locale).toMatch(/^\p{Nd}$/u); expect(showMinute('13:45', locale), locale).toMatch(/^\p{Nd}{2}$/u)
      for (const v of ['13:00', '13:05', '13:45', '13:59']) expect(readMinute(showMinute(v, locale), v), locale).toBe(v)
    }
    expect(showMinute('00:05', 'en')).toBe('5')
  })
  it('a typed minute is read, the hour stays; the arrows turn it around the hour', () => {
    for (const [typed, want] of [['5', '08:05'], ['05', '08:05'], [':30', '08:30'], ['12:15', '08:15'], ['٤٥', '08:45']] as const) expect(readMinute(typed, '08:00'), typed).toBe(want)
    for (const bad of ['', '60', '5:75', 'soon', '123']) expect(readMinute(bad, '08:00'), bad).toBeNull()
    expect(turnMinute('08:55', 5)).toBe('08:00'); expect(turnMinute('08:00', -5)).toBe('08:55')
  })
  it('a date is shown with its weekday, in the language', () => {
    expect(showDate('2026-12-31', 'en-US')).toBe('Thu, Dec 31, 2026')
    expect(showDate('2026-12-31', 'de')).toMatch(/31\. Dez\. 2026/)
  })
  it('a typed date is read in the language\'s order, by a month\'s name, or as ISO; without a year it is the next one to come', () => {
    expect(readDate('2026-12-31', 'en', today)).toBe('2026-12-31')
    expect(readDate('12/31/2026', 'en-US', today)).toBe('2026-12-31')
    expect(readDate('31.12.2026', 'de', today)).toBe('2026-12-31')
    expect(readDate('31/12', 'en-GB', today)).toBe('2026-12-31')
    expect(readDate('1/2', 'en-US', today)).toBe('2027-01-02') // already past this year: next year's
    expect(readDate('Dec 31', 'en', today)).toBe('2026-12-31')
    expect(readDate('31. Dezember 2026', 'de', today)).toBe('2026-12-31')
    expect(readDate(showDate('2027-03-05', 'en-US'), 'en-US', today)).toBe('2027-03-05')
    for (const bad of ['', 'tomorrowish', '2026-02-30', '13/40']) expect(readDate(bad, 'en-US', today), bad).toBeNull()
  })
  it('the arrow keys move a date by days and months, a time by minutes, across the day', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-12-31', -7)).toBe('2026-12-24')
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
    expect(addMinutes('23:55', 10)).toBe('00:05')
    expect(addMinutes('00:00', -5)).toBe('23:55')
  })
  // RULED 25 Dec 2026 (F6): the ordinary words of a language, from the language's own data (no list of words): noon, "at 5", today, tomorrow
  it('the ordinary words for a time and a date are read, in the language and in English', () => {
    expect([readTime('noon', 'en'), readTime('Noon', 'de'), readTime('midi', 'fr'), readTime('mittags', 'de'), readTime('Mittag', 'de'), readTime('mediodía', 'es'), readTime('正午', 'ja')]).toEqual(Array(7).fill('12:00'))
    expect([readTime('at 5', 'en'), readTime('at 5:30 pm', 'en'), readTime('um 17:00', 'de'), readTime('à 8h05', 'fr'), readTime('at noon', 'en')]).toEqual(['05:00', '17:30', '17:00', '08:05', '12:00'])
    expect([readDate('today', 'en', today), readDate('Tomorrow', 'en', today), readDate('morgen', 'de', today), readDate('demain', 'fr', today), readDate("aujourd'hui", 'fr', today), readDate('明日', 'ja', today), readDate('tomorrow', 'it', today)]).toEqual(['2026-12-24', '2026-12-25', '2026-12-25', '2026-12-25', '2026-12-24', '2026-12-25', '2026-12-25'])
  })
  it('what still cannot be read stays unread', () => {
    expect([readTime('25:99', 'en'), readTime('later', 'en'), readTime('at', 'en'), readTime('no', 'en'), readDate('someday', 'en', today), readDate('', 'en', today)]).toEqual(Array(6).fill(null))
  })
  it('a number of hours is said in the language', () => {
    expect([showHours(1, 'en'), showHours(6, 'en'), showHours(3, 'de'), showHours(2, 'fr')].map((t) => t.replace(/\s/g, ' '))).toEqual(['1 hour', '6 hours', '3 Stunden', '2 heures'])
  })
})

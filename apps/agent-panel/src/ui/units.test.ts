// SPDX-License-Identifier: AGPL-3.0-only
// ui/units.ts: a number with its unit, and how long ago, in the person's language.
import { afterEach, describe, expect, it } from 'vitest'
import { setLocale } from '@browser/i18n'
import { agoWords, clockWords, inWords, spanWords, unitWords } from './units'

const plain = (s: string): string => s.replace(/[\u00a0\u202f]/g, ' ')
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR

describe('a number with its unit, and how long ago, in the person’s language', () => {
  afterEach(async () => { await setLocale('en') })
  it.each([
    ['en', '7 days', '1 hour', '5 minutes ago', '3 days ago', 'just now'],
    ['de', '7 Tage', '1 Stunde', 'vor 5 Minuten', 'vor 3 Tagen', 'gerade eben'],
    ['fr', '7 jours', '1 heure', 'il y a 5 minutes', 'il y a 3 jours', undefined],
    ['ru', '7 дней', '1 час', '5 минут назад', '3 дня назад', undefined],
    ['ja', '7 日', '1 時間', '5 分前', '3 日前', undefined],
  ])('%s', async (locale, days, hour, minutesAgo, daysAgo, now) => {
    await setLocale(locale as 'en')
    expect([unitWords(7, 'day'), unitWords(1, 'hour'), agoWords(5 * MIN), agoWords(3 * DAY)].map(plain)).toEqual([days, hour, minutesAgo, daysAgo])
    if (now) expect(agoWords(20_000)).toBe(now)
  })
  it('says "in …" as one phrase, in the case the language needs ("in 3 Tagen", not "in 3 Tage")', async () => {
    const got: string[] = []
    for (const l of ['en', 'de', 'ru', 'fr'] as const) { await setLocale(l); got.push(plain(inWords(3 * DAY))) }
    expect(got).toEqual(['in 3 days', 'in 3 Tagen', 'через 3 дня', 'dans 3 jours'])
  })
  it('counts down in hours and minutes', () => { expect([clockWords(29), clockWords(65), clockWords(120)]).toEqual(['29 min', '1 hr 5 min', '2 hr']) })
  it('takes the largest unit that fits', () => {
    expect([spanWords(10_000), spanWords(45 * MIN), spanWords(47 * HOUR), spanWords(72 * HOUR)]).toEqual(['1 minute', '45 minutes', '47 hours', '3 days'])
  })
})

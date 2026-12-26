// SPDX-License-Identifier: AGPL-3.0-only
// Agent interface pass (area chat, C16 / C17): the words of a chat row (time, state, day group) are in the person's language, and the time follows Acira's language, not the computer's.
import { setLocale } from '@browser/i18n'
import { afterEach, describe, expect, it } from 'vitest'
import { DAY_LABEL, ago, dateNote, liveWord, statusWord } from './rowWords'

afterEach(async () => { await setLocale('en') })
const ENGLISH = /\b(ago|just now|stopped|interrupted|running|today|yesterday|earlier)\b/i

describe('chat row words are in the person’s language (C16)', () => {
  it('English keeps its own words', async () => {
    await setLocale('en')
    const now = 10_000_000_000
    expect([ago(now - 5_000, now), ago(now - 120_000, now), ago(now - 3 * 3600_000, now), ago(now - 2 * 86400_000, now)]).toEqual(['just now', '2 min ago', '3 h ago', '2 d ago'])
    expect([statusWord('stopped'), statusWord('interrupted'), liveWord('running')]).toEqual(['Stopped', 'Interrupted', 'Running'])
    expect([DAY_LABEL.today, DAY_LABEL.yesterday, DAY_LABEL.earlier]).toEqual(['Today', 'Yesterday', 'Earlier'])
  })
  it.each(['de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'ar', 'hi'] as const)('%s: no English word is left', async lang => {
    await setLocale(lang)
    const now = 10_000_000_000
    const words = [ago(now - 5_000, now), ago(now - 120_000, now), ago(now - 3 * 3600_000, now), ago(now - 2 * 86400_000, now), statusWord('stopped'), statusWord('interrupted'), liveWord('running'), DAY_LABEL.today, DAY_LABEL.yesterday, DAY_LABEL.earlier, dateNote(now - 86_400_000, now)]
    for (const w of words) expect(w, w).not.toMatch(ENGLISH)
  })
})

describe('a chat row’s time follows Acira’s language, not the computer’s (C17)', () => {
  const at = new Date(2026, 0, 15, 14, 5).getTime()
  it('German: 24-hour clock; English: 2:05 PM', async () => {
    await setLocale('de')
    expect(dateNote(at, at)).toBe('14:05')
    await setLocale('en')
    expect(dateNote(at, at)).toMatch(/^2:05\s?PM$/)
  })
  it('an older day is a date in the language’s own order', async () => {
    const now = new Date(2026, 0, 30, 10, 0).getTime()
    await setLocale('de')
    expect(dateNote(at, now)).toMatch(/^15\.\s?Jan/)
    await setLocale('en')
    expect(dateNote(at, now)).toMatch(/^15 Jan|Jan 15/)
  })
})

describe('the time under a message follows Acira’s language too (C17)', () => {
  it('German 24-hour clock', async () => {
    const { clockText } = await import('../chat/Messages')
    await setLocale('de')
    expect(clockText(new Date(2026, 0, 15, 14, 5).getTime())).toBe('14:05')
  }, 30000)
})

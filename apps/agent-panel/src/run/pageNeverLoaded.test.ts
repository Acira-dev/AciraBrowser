// SPDX-License-Identifier: AGPL-3.0-only
// agent review (browser review, panel area): a page that never loaded now sends its notice with a `reason` (agent-core tools/tab-load.ts loadReasonKey). The chat line says that reason in the person's
// words; "did not answer" is kept for the time-out only. Each reason, in all 13 languages.
import { setLocale } from '@browser/i18n'
import type { RunEvent } from '@contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { noticeText } from './WorkLog'

afterEach(async () => { await setLocale('en') })
const never = (values: Record<string, string | number | boolean>): Extract<RunEvent, { type: 'notice' }> => ({ type: 'notice', runId: 'r', chatId: 'c', seq: 1, at: 1, level: 'warn', tpl: 'notice.page_never_loaded', values })
const SITE = 'shop.example.com'
const OTHER = ['de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'ar', 'hi'] as const
const REASONS = ['no_answer', 'redirect_loop', 'error_page', 'empty', 'refused', 'broken_off', 'not_found', 'offline', 'insecure', 'blocked', 'crashed', 'failed'] as const
const ENGLISH: Record<(typeof REASONS)[number], string> = {
  no_answer: `${SITE} did not answer. The page never loaded.`,
  redirect_loop: `${SITE} kept redirecting, so the page never loaded.`,
  error_page: `${SITE} answered with an error (503) instead of the page, so the page never loaded.`,
  empty: `${SITE} sent an empty page (nothing at all), so the page never loaded.`,
  refused: `${SITE} refused the connection, so the page never loaded.`,
  broken_off: `${SITE} broke off the connection, so the page never loaded.`,
  not_found: `${SITE} could not be found: no site answers at that address, so the page never loaded.`,
  offline: `The internet connection was not available, so ${SITE} never loaded.`,
  insecure: `${SITE} could not be reached safely (its secure connection or certificate is not valid), so the page was not loaded.`,
  blocked: `The browser blocked ${SITE}, so the page was not loaded.`,
  crashed: `The page of ${SITE} crashed while it loaded, so it never loaded.`,
  failed: `${SITE} could not be loaded.`,
}
const line = (reason: string, extra: Record<string, string | number | boolean> = {}) => noticeText(never({ site: SITE, reason, ...extra }))

describe('English: one sentence per reason, "did not answer" only for the time-out', () => {
  it.each(REASONS)('%s', reason => {
    expect(line(reason, reason === 'error_page' ? { status: 503 } : {})).toBe(ENGLISH[reason])
  })

  it('"did not answer" is said for the time-out only', () => {
    for (const reason of REASONS) expect(line(reason, { status: 503 }).includes('did not answer'), reason).toBe(reason === 'no_answer')
  })

  it('an error page says its status when the core gave one, and nothing odd when it did not', () => {
    expect(line('error_page', { status: 404 })).toContain('an error (404) instead')
    expect(line('error_page')).toBe(`${SITE} answered with an error instead of the page, so the page never loaded.`)
    expect(line('error_page', { status: 'x' })).not.toContain('(x)')
    expect(line('error_page', { status: 99999 })).not.toContain('99999')
    expect(line('error_page', { status: -1 })).not.toContain('-1')
    expect(line('error_page', { status: 503.5 })).not.toContain('503.5')
  })

  it('the load error the core named still follows in brackets, as before', () => {
    expect(line('refused', { error: 'ERR_CONNECTION_REFUSED' })).toBe(`${ENGLISH.refused} (ERR_CONNECTION_REFUSED)`)
    expect(noticeText(never({ site: SITE, reason: 'no_answer', error: 'ERR_TIMED_OUT' }))).toBe(`${ENGLISH.no_answer} (ERR_TIMED_OUT)`)
  })

  it('an older notice with no reason reads as it always did; a reason this panel does not know reads as "could not be loaded", never as a time-out', () => {
    expect(noticeText(never({ site: SITE }))).toBe(ENGLISH.no_answer)
    expect(noticeText(never({ site: SITE, error: 'ERR_CONNECTION_REFUSED' }))).toBe(`${ENGLISH.no_answer} (ERR_CONNECTION_REFUSED)`)
    expect(line('something_new')).toBe(ENGLISH.failed)
    expect(line('')).toBe(ENGLISH.no_answer)
    expect(line('__proto__')).toBe(ENGLISH.failed)
    expect(line('constructor')).toBe(ENGLISH.failed)
  })

  it('the site is the one given, cut and cleaned like every notice; a hostile site name or reason breaks nothing', () => {
    const hostile = `<img src=x>${String.fromCharCode(0x202e, 0x200b)}${'a'.repeat(200)}`
    for (const reason of REASONS) {
      const text = noticeText(never({ site: hostile, reason, status: 503 }))
      expect(text, reason).not.toMatch(/[‮​]/)
      expect(text.length, reason).toBeLessThan(400)
    }
    expect(() => noticeText(never({ site: '', reason: 'refused' }))).not.toThrow()
  })
})

describe('the other 12 languages', () => {
  it.each(OTHER)('%s: every reason has its own sentence, with the site, and none is the English one', async lang => {
    await setLocale(lang)
    const seen = new Map<string, string>()
    for (const reason of REASONS) {
      const text = line(reason, reason === 'error_page' ? { status: 503 } : {})
      expect(text, reason).toContain(SITE)
      expect(text, reason).not.toBe(ENGLISH[reason])
      expect(text, reason).not.toMatch(/\{\w+\}/) // no parameter left in the text
      expect(text, reason).not.toMatch(/\bnever loaded\b|\bdid not answer\b|\bkept redirecting\b|\bcould not be\b/)
      expect(seen.has(text), `${reason} reads like ${seen.get(text)}`).toBe(false)
      seen.set(text, reason)
    }
  })

  it.each(OTHER)('%s: an error page names its status, and none is named when the core gave none', async lang => {
    await setLocale(lang)
    expect(line('error_page', { status: 503 })).toContain('(503)')
    expect(line('error_page')).not.toMatch(/\(\s*\)|undefined|NaN/)
  })
})

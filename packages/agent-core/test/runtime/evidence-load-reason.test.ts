// SPDX-License-Identifier: AGPL-3.0-only
// The evidence line under an answer whose page never loaded says the SAME reason as the chat line above it (the team, 17 Dec 2026). A real run showed "blocked" in the chat line
// and "did not answer" right under it. The core gives the reason as a fixed key on notice.page_never_loaded (tools/tab-load.ts loadReasonKey; the panel words its chat line by it:
// apps/agent-panel/src/run/WorkLog.tsx). Here: each of the 12 reasons, the time-out keeping "did not answer", an old chat with no reason reading as today, a reason this core does
// not know reading as "could not be loaded", and every new text present in all 13 languages with the same placeholders.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { RunEvent, StepEvent } from '../../src/contracts'
import { evidenceOf } from '../../src/runtime/evidence'
import { loadReasonKey } from '../../src/tools/tab-load'
import { sayEnglish } from '../../src/say'

const notice = (values: Record<string, unknown>): RunEvent => ({ type: 'notice', level: 'warn', tpl: 'notice.page_never_loaded', values }) as unknown as RunEvent
const failedOpen = { type: 'step', step: { workerId: 'root', tool: 'tabs', kind: 'tab_open', delivery: 'not_sent', profile: { profileId: 'p', name: 'P' }, summary: '' } as StepEvent } as RunEvent

/** The evidence line of a run whose only page never loaded, with these notice values: its id and its English. */
function lineFor(values: Record<string, unknown>): { id: string; en: string } {
  const ev = evidenceOf([failedOpen, notice(values)])
  const s = ev.says.find((x) => x.id.startsWith('say.evidence.pages_0'))
  expect(s).toBeDefined()
  expect(ev.says.map((x) => x.id)).not.toContain('say.evidence.pages_0')
  return { id: s!.id, en: sayEnglish(s!) }
}

const CASES: Array<[reason: string, id: string, english: string]> = [
  ['no_answer', 'say.evidence.pages_0_never', 'No page could be read: shop.test did not answer'],
  ['redirect_loop', 'say.evidence.pages_0_never_redirects', 'No page could be read: shop.test kept redirecting'],
  ['error_page', 'say.evidence.pages_0_never_error_page', 'No page could be read: shop.test answered with an error'],
  ['empty', 'say.evidence.pages_0_never_empty', 'No page could be read: shop.test sent an empty page'],
  ['refused', 'say.evidence.pages_0_never_refused', 'No page could be read: shop.test refused the connection'],
  ['broken_off', 'say.evidence.pages_0_never_broken_off', 'No page could be read: shop.test broke off the connection'],
  ['not_found', 'say.evidence.pages_0_never_not_found', 'No page could be read: shop.test could not be found'],
  ['offline', 'say.evidence.pages_0_never_offline', 'No page could be read: the internet connection was not available, so shop.test never loaded'],
  ['insecure', 'say.evidence.pages_0_never_insecure', 'No page could be read: shop.test could not be reached safely'],
  ['blocked', 'say.evidence.pages_0_never_blocked', 'No page could be read: the browser blocked shop.test'],
  ['crashed', 'say.evidence.pages_0_never_crashed', 'No page could be read: the page of shop.test crashed while it loaded'],
  ['failed', 'say.evidence.pages_0_never_failed', 'No page could be read: shop.test could not be loaded'],
]

describe('the evidence line says the same reason as the chat line', () => {
  for (const [reason, id, english] of CASES) {
    it(`${reason}: ${english}`, () => {
      const line = lineFor({ site: 'shop.test', reason, error: 'ERR_X' })
      expect(line.id).toBe(id)
      expect(line.en).toBe(english)
    })
  }

  it('an error page names its HTTP status when the core gave one (a whole number 100 to 599), and only then', () => {
    expect(lineFor({ site: 'shop.test', reason: 'error_page', status: 503 }).en).toBe('No page could be read: shop.test answered with an error (503)')
    for (const status of [undefined, 99, 600, 503.5, '503', 'x']) expect(lineFor({ site: 'shop.test', reason: 'error_page', ...(status !== undefined ? { status } : {}) }).en).toBe('No page could be read: shop.test answered with an error')
  })

  it('an old chat (a notice with no reason) and the time-out read as they always did: "did not answer"', () => {
    expect(lineFor({ site: 'shop.test' })).toEqual({ id: 'say.evidence.pages_0_never', en: 'No page could be read: shop.test did not answer' })
    expect(lineFor({ site: 'shop.test', reason: 'no_answer', error: 'ERR_TIMED_OUT' }).id).toBe('say.evidence.pages_0_never')
  })

  it('a reason this core does not know (a newer core wrote the chat) reads as "could not be loaded", never as "did not answer"', () => {
    expect(lineFor({ site: 'shop.test', reason: 'something_new' }).id).toBe('say.evidence.pages_0_never_failed')
    expect(lineFor({ site: 'shop.test', reason: 42 }).id).toBe('say.evidence.pages_0_never_failed')
  })

  it('the line follows the LAST page that never loaded (the one the answer is about)', () => {
    const ev = evidenceOf([failedOpen, notice({ site: 'a.test', reason: 'refused' }), notice({ site: 'b.test', reason: 'blocked' })])
    expect(sayEnglish(ev.says.find((x) => x.id.startsWith('say.evidence.pages_0'))!)).toBe('No page could be read: the browser blocked b.test')
  })

  it('every reason the core gives has its own line (the tools\' loadReasonKey and this table agree)', () => {
    const reasons = new Set(['', 'ERR_TIMED_OUT', 'ERR_TOO_MANY_REDIRECTS', 'ERR_HTTP_RESPONSE_CODE_FAILURE', 'ERR_EMPTY_RESPONSE', 'ERR_CONNECTION_REFUSED', 'ERR_CONNECTION_RESET', 'ERR_NAME_NOT_RESOLVED', 'ERR_INTERNET_DISCONNECTED', 'ERR_CERT_DATE_INVALID', 'ERR_BLOCKED_BY_CLIENT', 'RENDER_PROCESS_GONE', 'ERR_SOMETHING'].map((e) => loadReasonKey(e || undefined)))
    expect([...reasons].sort()).toEqual(CASES.map((c) => c[0]).sort())
  })
})

describe('the new texts are in all 13 languages', () => {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../src/i18n')
  const LANGS = ['en', 'ar', 'de', 'es', 'fr', 'hi', 'it', 'ja', 'ko', 'pt-BR', 'ru', 'tr', 'zh-CN']
  const holes = (s: string): string[] => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort()
  for (const lang of LANGS) {
    it(`${lang}: every reason's line, with {site} (and {status} for the error page)`, () => {
      const cat = JSON.parse(readFileSync(path.join(dir, `${lang}.json`), 'utf8')) as Record<string, string>
      for (const [, id, english] of CASES) {
        const text = cat[id]
        expect(text, `${lang} ${id}`).toBeTypeOf('string')
        expect(holes(text!), `${lang} ${id}`).toEqual(id.endsWith('_error_page') ? ['site', 'status'] : ['site'])
        if (lang === 'en') expect(text!.replace('{site}', 'shop.test').replace('{status}', '')).toBe(english)
        else expect(text, `${lang} ${id} is translated`).not.toBe(cat[id] === undefined ? '' : JSON.parse(readFileSync(path.join(dir, 'en.json'), 'utf8'))[id])
      }
    })
  }
})

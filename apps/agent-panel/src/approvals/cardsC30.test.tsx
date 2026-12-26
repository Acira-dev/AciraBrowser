// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// C30 (agent UI pass, after the core's C26): "because the page was closed" and its neighbours in answeredVia, the page-closed sentence and the Denied / Expired labels are catalog words in every language.
import { render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalView } from '../state/runs'

afterEach(async () => { vi.resetModules(); await (await import('@browser/i18n')).setLocale('en') })
const KEYS = ['pn.approvals.answeredVia.tab', 'pn.approvals.answeredVia.phone', 'pn.approvals.answeredVia.panel', 'pn.approvals.answeredVia.timeout', 'pn.approvals.answeredVia.rules', 'pn.approvals.pageClosedNothingDone', 'pn.run.labels.denied', 'pn.run.labels.expired']

describe('C30: the words of an answered question in the person\'s language', () => {
  it('answeredVia reads in German, Sie form', { timeout: 30000 }, async () => {
    vi.resetModules()
    await (await import('@browser/i18n')).setLocale('de')
    const { answeredVia } = await import('./templates')
    expect(answeredVia('tab')).toBe('weil die Seite geschlossen wurde')
    expect(answeredVia('phone')).toBe('auf Ihrem Handy beantwortet')
    expect(answeredVia('rules')).toBe('weil Sie die Website entfernt haben')
    expect(answeredVia('timeout')).toBe('Zeit abgelaufen')
  })
  it('the record of a question withdrawn because its page closed says so in Arabic', { timeout: 30000 }, async () => {
    vi.resetModules()
    await (await import('@browser/i18n')).setLocale('ar')
    const { AnsweredRecord } = await import('./ApprovalCard')
    const approval = { request: { id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: { profileId: 'p1', label: 'A', name: 'Personal', home: true }, actionClass: 'click', tpl: 'approval.click', values: { label: 'Next' }, origin: 'https://shop.test', ruleIds: [], whyTpl: 'why', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false }, resolved: { choice: 'withdrawn', via: 'tab', at: 1_800_000_000_000 } } as unknown as ApprovalView
    const { container } = render(<AnsweredRecord approval={approval} />)
    expect(container.textContent).toContain('أُغلقت الصفحة. لم يُنفَّذ أي شيء.')
    expect(container.textContent).not.toMatch(/page was closed/)
  })
  it('every language has its own words for all eight', () => {
    const en = JSON.parse(readFileSync(resolve(process.cwd(), '../../src/i18n/en.json'), 'utf8')) as Record<string, string>
    for (const lang of ['de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'ar', 'hi']) {
      const d = JSON.parse(readFileSync(resolve(process.cwd(), `../../src/i18n/${lang}.json`), 'utf8')) as Record<string, string>
      for (const k of KEYS) { expect(d[k], `${lang} ${k}`).toBeTruthy(); expect(d[k], `${lang} ${k}`).not.toBe(en[k]) }
    }
  })
})

// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// C29 (agent UI pass, found in the real app in German): a card row says what kind of action it is in the person's language (the core's English label is only the fallback), and the plan-row words are real translations.
import { render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CardRow } from '@contracts'

afterEach(async () => { vi.resetModules(); await (await import('@browser/i18n')).setLocale('en') })
const row = (cls: string, label: string, decision: 'allow' | 'ask' | 'block'): CardRow => ({ rule: { id: 'r1', revision: 1, layer: 'default', scope: 'general', actionClass: cls, decision, locked: false, source: 'acira_default', createdAt: 1 }, provenance: 'default', suggested: false, label } as unknown as CardRow)

describe('C29: card rows in the person\'s language', () => {
  it('a row from the core (English label) reads in German', { timeout: 30000 }, async () => {
    vi.resetModules()
    await (await import('@browser/i18n')).setLocale('de')
    const { CardRule } = await import('./CardRule')
    const { container } = render(<ul><CardRule row={row('input_text', 'Type into fields', 'allow')} editable={false} onChange={() => undefined} /><CardRule row={row('purchase', 'Pay or buy', 'block')} editable={false} onChange={() => undefined} /></ul>)
    const labels = [...container.querySelectorAll('.au-rule__words > span')].map(e => e.textContent)
    expect(labels).toEqual(['In Felder tippen', 'Bezahlen oder kaufen'])
  })
  it('the plan-row words are translated, not copies of the English', () => {
    const en = JSON.parse(readFileSync(resolve(process.cwd(), '../../src/i18n/en.json'), 'utf8')) as Record<string, string>
    for (const lang of ['de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'ar', 'hi']) {
      const d = JSON.parse(readFileSync(resolve(process.cwd(), `../../src/i18n/${lang}.json`), 'utf8')) as Record<string, string>
      for (const k of ['pc.what.other_sites', 'pc.what.any_site', 'pc.what.subscription', 'pc.what.address_payment', 'pc.what.sign_in', 'pc.src.not_asked', 'pc.src.suggested_ai', 'pc.where.stay', 'pc.where.open', 'pc.site.proposed', 'pc.site.remove', 'pc.checking', 'pc.plan.toggle', 'say.row.cart_add']) expect(d[k], `${lang} ${k}`).not.toBe(en[k])
    }
  })
})

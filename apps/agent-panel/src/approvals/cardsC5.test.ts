// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// C5 (agent UI pass): the words of the decision cards come from the catalogs in every language: Allow / Ask / Block, Default, Run, Sending…, "on <site>", "for <amount>", "Press “x”".
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setLocale } from '@browser/i18n'

const LANGS = ['en', 'de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'ar', 'hi']
const NEW_KEYS = ['pc.src.default', 'pc.src.approved', 'pc.src.skill', 'pn.approvals.ApprovalCard.onSite', 'pn.approvals.ApprovalCard.forAmount', 'pn.approvals.ApprovalCard.pressTitle']
afterEach(async () => { vi.resetModules(); await (await import('@browser/i18n')).setLocale('en'); await setLocale('en') })

describe('C5: catalogs', () => {
  it('every new word is in all 13 languages and keeps its parameters', () => {
    for (const lang of LANGS) {
      const cat = JSON.parse(readFileSync(join(process.cwd(), '../../src/i18n', `${lang}.json`), 'utf8')) as Record<string, string>
      for (const k of NEW_KEYS) expect(cat[k], `${lang} ${k}`).toBeTruthy()
      expect(cat['pn.approvals.ApprovalCard.onSite'], lang).toContain('{site}')
      expect(cat['pn.approvals.ApprovalCard.forAmount'], lang).toContain('{amount}')
      expect(cat['pn.approvals.ApprovalCard.pressTitle'], lang).toContain('{name}')
    }
  })
})

describe('C5: the card speaks the person\'s language', () => {
  it('German decision names and sources are not the English words', async () => {
    vi.resetModules()
    await (await import('@browser/i18n')).setLocale('de')
    const model = await import('../features/rules/model')
    expect([model.DECISION_WORD.allow, model.DECISION_WORD.ask, model.DECISION_WORD.block]).toEqual(['Erlauben', 'Fragen', 'Sperren'])
    const { sourceLabel } = await import('../permissions/CardRule')
    expect(sourceLabel({ source: 'default', provenance: 'acira_default' } as never)).toBe('Standard')
  })
})

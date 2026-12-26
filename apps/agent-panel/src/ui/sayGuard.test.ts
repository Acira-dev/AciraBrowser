// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// The core's sentences in every language (R101 UI-9, "say"): every id the core can emit (packages/agent-core/src/say.ts SAY_EN: the step lines, the rows of Activity, the Audit log and the Backtest,
// the names of the rules that decided, the reasons a question is asked) has a message in all 13 catalogs with the same parameters, and English is exactly the core's text, so a row stored with its
// English beside the id reads the same in English as before. The panel's own sentences about a rule (rl.*) and the plain nouns of a control's role (ax.role.*) are guarded the same way.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { SAY_EN } from '../../../../packages/agent-core/src/say'
import { SAY_AI_EN } from '../../../../packages/agent-core/src/say-ai'

const browser = path.resolve(__dirname, '../../../..')
const LANGS = ['en', 'de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'ar', 'hi'] as const
const catalog = (lang: string): Record<string, string> => JSON.parse(readFileSync(path.join(browser, 'src/i18n', `${lang}.json`), 'utf8')) as Record<string, string>
const params = (text: string): string => [...new Set([...text.matchAll(/\{(\w+)(?:,|\})/g)].map((m) => m[1]))].sort().join(',')
const catalogs = Object.fromEntries(LANGS.map((l) => [l, catalog(l)]))
const en = catalogs.en!

describe('the core’s sentences are catalog messages in all 13 languages', () => {
  it('has every id of the core in every language with the same parameters', () => {
    const ids = Object.keys(SAY_EN)
    expect(ids.length).toBeGreaterThan(300)
    const missing: string[] = []
    for (const lang of LANGS) for (const id of ids) {
      const text = catalogs[lang]![id]
      if (!text || !text.trim()) missing.push(`${lang} ${id}`)
      else if (params(text) !== params(SAY_EN[id as keyof typeof SAY_EN])) missing.push(`${lang} ${id}: parameters ${params(text)} != ${params(SAY_EN[id as keyof typeof SAY_EN])}`)
    }
    expect(missing).toEqual([])
  })
  it('says in English exactly what the core writes beside each id', () => {
    const differs = Object.entries(SAY_EN).filter(([id, text]) => en[id] !== text).map(([id]) => id)
    expect(differs).toEqual([])
  })
// ENTERPRISE (24 Nov): sentences of the enterprise controls, new ids: English in all 13 catalogs until they are translated (the originals); they do not count against the limit below
const ENGLISH_ORIGINALS: ReadonlySet<string> = new Set(["say.rule.managed","say.rule.limit","say.rule.managed_limit","say.audit.stop_kill","say.audit.stop_managed","say.audit.paused","say.audit.resumed","say.why.managed_site_block","say.why.managed_site_allow","say.why.managed_action_block","say.why.managed_action_ask","say.why.managed_unusable","say.why.limit_user_actionsPerMinute","say.why.limit_user_actionsPerTask","say.why.limit_user_sitesPerTask","say.why.limit_user_allowsInARow","say.why.limit_user_spendApprovalsPerDay","say.why.limit_user_runMinutes","say.why.limit_managed_actionsPerMinute","say.why.limit_managed_actionsPerTask","say.why.limit_managed_sitesPerTask","say.why.limit_managed_allowsInARow","say.why.limit_managed_spendApprovalsPerDay","say.why.limit_managed_runMinutes","say.rule.mask"])
  it('keeps no other language on the English text of a sentence that is not a name, a number or a symbol', () => {
    const same: string[] = []
    for (const lang of LANGS) {
      if (lang === 'en') continue
      for (const [id, text] of Object.entries(SAY_EN)) {
        if (ENGLISH_ORIGINALS.has(id)) continue
        // a sentence that is only a parameter or a symbol (the decision frame "{what} {detail}", "{word}") may read the same in every language
        if (/^[{}\s\w.,;:()•#-]*$/.test(text.replace(/\{[^}]*\}/g, ''))) continue
        if (catalogs[lang]![id] === text) same.push(`${lang} ${id}`)
      }
    }
    // a handful of short words are the same word (link, tab, option, 2FA ...): the list only has to stay short
    expect(same.length).toBeLessThan(60)
  })
  it('has the {ai} twin of every sentence about what the AI does (premium pass), in all 13 languages, with the AI as a parameter', () => {
    const missing: string[] = []
    for (const [id, text] of Object.entries(SAY_AI_EN)) {
      expect(id.endsWith('Ai') && id.slice(0, -2) in SAY_EN, `${id} is the twin of a core sentence`).toBe(true)
      expect(params(text), id).toContain('ai')
      expect(en[id], id).toBe(text)
      for (const lang of LANGS) {
        const own = catalogs[lang]![id]
        if (!own || !own.trim()) missing.push(`${lang} ${id}`)
        else if (params(own) !== params(text)) missing.push(`${lang} ${id}: parameters ${params(own)} != ${params(text)}`)
        else if (!own.includes('{ai}')) missing.push(`${lang} ${id}: the AI is not named`)
      }
    }
    // 14.12 H31 (the team, 23 Dec): "the agent" is the doer in every line about tasks, whichever AI is connected; the twins of the 37 sentences about what the agent does went
    // with it (their base says "the agent"), and B6's "Given back to the agent", and the three where the AI was the one reading or told (refused_stop, refused_end, twin_fetched).
    // What stays names the AI only where a line is about the AI itself: the instructions a page aimed at it, the words that came from it
    expect(Object.keys(SAY_AI_EN).length).toBeGreaterThanOrEqual(6)
    expect(missing).toEqual([])
  })
  it('keeps the base sentence as it is: the twin is only used when an AI is connected', () => {
    for (const id of Object.keys(SAY_AI_EN)) expect(SAY_EN[id.slice(0, -2) as keyof typeof SAY_EN], id).toBeTruthy()
  })
  it('has the Rules form and sentence pieces (rl.*) and the control nouns (ax.role.*) in every language', () => {
    const ids = Object.keys(en).filter((k) => /^(rl|ax\.role)\./.test(k))
    expect(ids.length).toBeGreaterThanOrEqual(70)
    for (const lang of LANGS) for (const id of ids) {
      expect(catalogs[lang]![id], `${lang} ${id}`).toBeTruthy()
      expect(params(catalogs[lang]![id]!), `${lang} ${id}`).toBe(params(en[id]!))
    }
  })
})

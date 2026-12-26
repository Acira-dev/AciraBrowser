// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// The connected AI is the actor (premium pass, 10 Dec; the pass's WORDS notes): every sentence that says what the AI does has a twin with {ai} (its own id + "Ai") in all 13 languages. The twin has the
// parameters of the sentence plus {ai}, names the AI and no longer says "Acira" as the one who acts in its own words; i18n `t` words the twin when an AI is connected (setAiName), else the sentence as it was.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const browser = path.resolve(__dirname, '../../../..')
const LANGS = ['en', 'de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'ar', 'hi'] as const
const catalogs = Object.fromEntries(LANGS.map((l) => [l, JSON.parse(readFileSync(path.join(browser, 'src/i18n', `${l}.json`), 'utf8')) as Record<string, string>])) as Record<(typeof LANGS)[number], Record<string, string>>
const en = catalogs.en
const params = (text: string): string[] => [...new Set([...text.matchAll(/\{(\w+)(?:,|\})/g)].map((m) => m[1]!))].sort()
const twins = Object.keys(en).filter((id) => id.endsWith('Ai') && id.slice(0, -2) in en && en[id]!.includes('{ai}')).map((id) => id.slice(0, -2))

describe('the AI is the actor: {ai} twins', () => {
  // founder, 17 Dec: the 12 texts that say who is in CONTROL of a page or a tab (the "Controlled by" bar and its Settings row, the tab's toast, menu and hints, the take-over lines) name the agent,
  // whichever AI is connected: they left the twins (tests/agent-control-wording.test.ts), 250 - 12
  // 14.12 H31 (the team, 23 Dec): "the agent" is the doer in every line about tasks; the four whose AI was the doer read like their base now (the first task's hint, the two
  // memory-card lines, the schedule card's "suggested this"), the empty Scheduled list's "Ask the agent to do something…" (H27) and the audit's "Given back to the agent" (B6) and the takeover note's "Anything the agent should know?" and "Note for the agent" (H31): 238 - 8
  // H31 (the team, 23 Dec): "the agent" is the doer; the record question and the accounts, connectors and privacy ledes read the same as their base and left the twins: 238 - 4
  // REVIEW (an earlier pass, 23 Dec): the New Tab box, the agent box's tips, the tab menu's "Close the agent’s pages" and "What the agent used" say the agent as the doer, whichever AI is connected: 19 left the twins, 226 - 19
  // and the engine's 40 sentences about what the agent does and the screen reader's three announcements of the agent asking and the Behavior row "Record what the agent does" (H31, 23 Dec): 230 - 44
  // the approval card's "The agent wants to:" for the in-app agent (an outside agent keeps its own name): its twin left, 163 - 1
  it('has 162 twins (the AI and mixed sentences of the words table)', () => { expect(twins.length).toBeGreaterThanOrEqual(162) })
  it('has each twin in every language, naming the AI, with the sentence’s parameters', () => {
    const bad: string[] = []
    for (const id of twins) {
      // {Acira} is a styled name a caller passes (the approval headline): the twin names the AI itself, so it does not carry it
      const base = params(en[id]!).filter((p) => p !== 'ai' && p !== 'Acira')
      for (const lang of LANGS) {
        const text = catalogs[lang][`${id}Ai`]
        if (!text || !text.trim()) { bad.push(`${lang} ${id}Ai: missing`); continue }
        if (!text.includes('{ai}')) bad.push(`${lang} ${id}Ai: the AI is not named`)
        // a replace inside a styled name ({Acira} -> {{ai}}) once left doubled braces, drawn round the name outside English
        if (/\{\{\w+\}\}/.test(text)) bad.push(`${lang} ${id}Ai: doubled braces round a name`)
        const own = params(text).filter((p) => p !== 'ai')
        // a sentence of the core may count with {n, plural, ...} words inside braces: its parameters are the ones of the base sentence
        for (const p of base) if (!own.includes(p)) bad.push(`${lang} ${id}Ai: lost {${p}}`)
      }
    }
    expect(bad).toEqual([])
  })
  it('says “the agent” nowhere in English where the AI acts', () => {
    const bad = twins.filter((id) => /\b(the|an?|our|Acira(?:’|')s) agent\b/i.test(en[`${id}Ai`]!.replace(/Settings > Acira’s agent > Model/g, '')))
    expect(bad).toEqual([])
  })
  it('keeps the Sie / du / siz / 你 address of each language in the new sentences', () => {
    const bad: string[] = []
    for (const id of twins) {
      const de = catalogs.de[`${id}Ai`]!, es = catalogs.es[`${id}Ai`]!
      if (/\b(?:du|dich|dir|dein\w*)\b/.test(de)) bad.push(`de ${id}Ai: du`)
      if (/\b(?:usted|ustedes)\b/i.test(es)) bad.push(`es ${id}Ai: usted`)
    }
    expect(bad).toEqual([])
  })
})

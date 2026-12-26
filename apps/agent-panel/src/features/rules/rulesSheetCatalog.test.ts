// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// No English-only UI in the Rules sheet, the Before -> After card and their notices (R101 W-RULES B/C): the browser's own literal scanner (scripts/i18n-scan.mjs, with sentence
// detection on) finds no user-visible literal in the new files, every message id they name (rs.* the sheet, rc.* the card, rn.* the notices) is in all 13 catalogs with the same parameters, and the
// ids the core's audit will use for these notices (say.answer.withdrawn, say.notice.site_removed ...) are there too, in English exactly as the core writes the withdrawn answer.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { SAY_EN } from '../../../../../packages/agent-core/src/say'

const src = path.resolve(__dirname, '../..')
const browser = path.resolve(src, '../../..')
const LANGS = ['en', 'de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'ar', 'hi'] as const
/** The files written for this feature (wholly new); they hold no literal. */
const NEW_FILES = ['features/rules/RulesSheet.tsx', 'features/rules/ChangeTable.tsx', 'features/rules/planModel.ts']
/** Files that carry some of its ids among older words. */
const USING = [...NEW_FILES, 'features/rules/RuleChangeCard.tsx', 'features/rules/model.ts', 'run/WorkLog.tsx', 'run/labels.ts', 'app/App.tsx']

const read = (file: string): string => readFileSync(path.join(src, file), 'utf8')
const catalog = (lang: string): Record<string, string> => JSON.parse(readFileSync(path.join(browser, 'src/i18n', `${lang}.json`), 'utf8')) as Record<string, string>
const params = (text: string): string => [...new Set([...text.matchAll(/\{(\w+)(?:,|\})/g)].map((m) => m[1]))].sort().join(',')

describe('the Rules sheet, the change card and their notices speak the person\'s language', () => {
  it('has no user-visible literal in the new files (the browser\'s own scanner, sentences on)', async () => {
    const scanner = (await import(/* @vite-ignore */ pathToFileURL(path.join(browser, 'scripts/i18n-scan.mjs')).href)) as { scanSource: (file: string, text: string, options?: { sentences?: boolean }) => Array<{ file: string; line: number; text: string }> }
    const found = NEW_FILES.flatMap((f) => scanner.scanSource(`src/${f}`, read(f), { sentences: true }))
    expect(found.map((f) => `${f.file}:${f.line} ${f.text}`)).toEqual([])
  })

  it('every rs.* / rc.* / rn.* id they name is in all 13 catalogs with the same parameters', () => {
    const en = catalog('en')
    const ids = new Set<string>(['rs.group.free', 'rs.group.ask', 'rs.group.never', 'rs.d.allow', 'rs.d.ask', 'rs.d.block']) // built from a value: rs.group.${group}, rs.d.${decision}
    for (const f of USING) for (const m of read(f).matchAll(/\b(?:tr|t)\(\s*'((?:rs|rc|rn)\.[A-Za-z0-9_.]+)'/g)) ids.add(m[1]!)
    for (const f of USING) for (const m of read(f).matchAll(/\?\s*'((?:rs|rc|rn)\.[A-Za-z0-9_.]+)'\s*:\s*'((?:rs|rc|rn)\.[A-Za-z0-9_.]+)'/g)) { ids.add(m[1]!); ids.add(m[2]!) } // t(a ? 'rs.x' : 'rs.y')
    expect(ids.size).toBeGreaterThan(70)
    expect([...ids].filter((id) => !(id in en))).toEqual([])
    const bad: string[] = []
    for (const lang of LANGS) {
      const c = catalog(lang)
      for (const id of ids) {
        if (!c[id]?.trim()) bad.push(`${lang} ${id}: missing`)
        else if (params(c[id]!) !== params(en[id]!)) bad.push(`${lang} ${id}: parameters ${params(c[id]!)} != ${params(en[id]!)}`)
      }
    }
    expect(bad).toEqual([])
  })

  it('has the sentences the core\'s audit will use for these notices and a withdrawn answer, in every language', () => {
    const ids = ['say.answer.withdrawn', 'say.notice.site_removed', 'say.notice.site_removed_sent', 'say.notice.site_removed_idle', 'say.notice.sites_limited', 'say.notice.sites_limited_idle', 'say.notice.rules_open']
    for (const lang of LANGS) for (const id of ids) expect(catalog(lang)[id], `${lang} ${id}`).toBeTruthy()
    expect(catalog('en')['say.answer.withdrawn']).toBe(SAY_EN['say.answer.withdrawn' as keyof typeof SAY_EN])
    // another language never keeps the English words of the withdrawn answer
    for (const lang of LANGS.filter((l) => l !== 'en')) expect(catalog(lang)['say.answer.withdrawn']).not.toBe(catalog('en')['say.answer.withdrawn'])
  })
})

// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// No English-only UI (R101 UI-9): every word the Audit log and the Backtest page show is a catalog message (src/i18n/*.json through ui/tr.ts). This runs the browser's own
// literal scanner (scripts/i18n-scan.mjs, the one tests/i18n-guard.test.ts and tests/settings-translated.test.ts use) over every source file of the two feature folders, with
// sentence detection on, and fails on any user-visible string that is not routed through the catalog: JSX text, a label/title/aria/placeholder prop, a sentence-like literal anywhere.
// A literal that must stay as it is (a test hook, a product name) is marked `i18n-ignore` on its line, as everywhere in the browser. Also: every message id these folders use exists, in every
// language, with the same parameters.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = path.dirname(fileURLToPath(import.meta.url))
const browser = path.resolve(here, '../../../..')
const FOLDERS = ['audit', 'backtest', 'quarantine'] as const
const LANGS = ['en', 'de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'ar', 'hi'] as const

const sources = (): Array<{ file: string; text: string }> =>
  FOLDERS.flatMap((dir) =>
    readdirSync(path.join(here, dir))
      .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.(ts|tsx)$/.test(f))
      .map((f) => ({ file: `src/features/${dir}/${f}`, text: readFileSync(path.join(here, dir, f), 'utf8') })),
  )

const catalog = (lang: string): Record<string, string> => JSON.parse(readFileSync(path.join(browser, 'src/i18n', `${lang}.json`), 'utf8')) as Record<string, string>
const params = (text: string): string => [...new Set([...text.matchAll(/\{(\w+)(?:,|\})/g)].map((m) => m[1]))].sort().join(',')

describe('Audit log and Backtest: no English-only UI', () => {
  it('has no user-visible literal outside the catalog (the browser’s own scanner, sentences on)', async () => {
    const scanner = (await import(/* @vite-ignore */ pathToFileURL(path.join(browser, 'scripts/i18n-scan.mjs')).href)) as { scanSource: (file: string, text: string, options?: { sentences?: boolean }) => Array<{ file: string; line: number; text: string }> }
    const files = sources()
    expect(files.length).toBeGreaterThan(15)
    const found = files.flatMap(({ file, text }) => scanner.scanSource(file, text, { sentences: true }))
    expect(found.map((f) => `${f.file}:${f.line} ${f.text}`)).toEqual([])
  })

  it('every message id these folders name exists in all 13 catalogs with the same parameters', () => {
    const en = catalog('en')
    const ids = new Set<string>()
    for (const { text } of sources()) {
      for (const m of text.matchAll(/\b(?:tr|t)\(\s*'((?:al|bt)\.[A-Za-z0-9_.]+)'/g)) ids.add(m[1]!)
      for (const m of text.matchAll(/'((?:al|bt)\.[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*)'/g)) ids.add(m[1]!)
    }
    // ids built from a value (al.g.${id}, al.d.${id}, al.tg.${t}, bt.w.${d}, bt.n.${d}, bt.cc.${code}): every member of those families is a catalog message
    const families = ['al.g.', 'al.d.', 'al.tg.', 'bt.w.', 'bt.n.', 'bt.cc.']
    for (const f of families) expect(Object.keys(en).filter((k) => k.startsWith(f)).length, f).toBeGreaterThan(2)
    expect(ids.size).toBeGreaterThan(40)
    const missing = [...ids].filter((id) => !(id in en))
    expect(missing).toEqual([])
    for (const lang of LANGS) {
      const c = catalog(lang)
      for (const id of Object.keys(en).filter((k) => /^(al|bt)\./.test(k))) {
        expect(c[id], `${lang} ${id}`).toBeTruthy()
        expect(params(c[id]!), `${lang} ${id}`).toBe(params(en[id]!))
      }
    }
  })
})

// UI-PASS 2: the guard above only held three feature folders, so ~2900 literals elsewhere (approval card, composer, Settings pages...) stayed English in every language. This holds the WHOLE panel
// (every non-test source under src/, except the dev-only scripted bridge ipc/mock.ts and the dev pages src/dev) and the agent's renderer hooks in the browser: a new literal fails the build.
const walkAll = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walkAll(path.join(dir, e.name)) : [path.join(dir, e.name)]))
const HOOKS = ['src/features/newtab/AciraBox.tsx', 'src/features/newtab/AgentNewTabComposer.tsx', 'src/ui/agentGlow.ts', 'src/agentGlow/glowPage.ts'] as const
const wholeSources = (): Array<{ file: string; text: string }> => [
  ...walkAll(path.join(here, '..'))
    .map((f) => f.split(path.sep).join('/'))
    .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.(test|d)\.(ts|tsx)$|\.d\.ts$/.test(f) && !/\/dev\//.test(f) && !/\/ipc\/mock\.ts$/.test(f))
    .map((f) => ({ file: f.slice(f.indexOf('/agent-panel/') + 1), text: readFileSync(f, 'utf8') })),
  ...HOOKS.map((f) => ({ file: `acira-browser/${f}`, text: readFileSync(path.join(browser, f), 'utf8') })),
]

describe('the whole panel and the agent hooks: no English-only UI', () => {
  it('has no user-visible literal outside the catalog', async () => {
    const scanner = (await import(/* @vite-ignore */ pathToFileURL(path.join(browser, 'scripts/i18n-scan.mjs')).href)) as { scanSource: (file: string, text: string, options?: { sentences?: boolean; phrases?: boolean }) => Array<{ file: string; line: number; text: string }> }
    const files = wholeSources()
    expect(files.length).toBeGreaterThan(300)
    const found = files.flatMap(({ file, text }) => scanner.scanSource(file, text, { sentences: true, phrases: true }))
    expect(found.map((f) => `${f.file}:${f.line} ${f.text}`)).toEqual([])
  })

  it('every pn.* / agentbox.* / glow.* id the code names exists in all 13 catalogs with the same parameters', () => {
    const en = catalog('en')
    const ids = new Set<string>()
    for (const { text } of wholeSources()) for (const m of text.matchAll(/["'`]((?:pn|agentbox|glow)\.[A-Za-z0-9_.]+)["'`]/g)) ids.add(m[1]!)
    expect(ids.size).toBeGreaterThan(1500)
    expect([...ids].filter((id) => !(id in en))).toEqual([])
    for (const lang of LANGS) {
      const c = catalog(lang)
      const bad = [...ids].filter((id) => !c[id] || params(c[id]!) !== params(en[id]!))
      expect(bad, lang).toEqual([])
    }
  })
})

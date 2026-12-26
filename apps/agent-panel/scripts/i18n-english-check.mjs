// SPDX-License-Identifier: AGPL-3.0-only
// English must stay what the source wrote (UI-PASS 3). UI-PASS 2 moved ~2,700 sentences of the panel into the catalog; a stray space or a lost word in en.json is a silent change of wording on a
// screen nobody re-reads. `i18n-english-originals.json` holds the English of every moved string as the source had it before the move (git 4b7c25e3, rebuilt by running the converter over that
// tree), plus plural sentences rendered with sample counts. This compares the catalog with it.
//   node apps/agent-panel/scripts/i18n-english-check.mjs      -> prints the mismatches and exits 1 when there is one
// A NEW string a later change adds is not in the file: add its original wording there (the source's own literal) or leave it out; only moved strings are pinned. The test
// src/features/englishUnchanged.test.ts runs this, plus the plural renders through the browser's own formatter, and the typography check over all 13 catalogs.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
export const catalogDir = path.resolve(here, '../../../src/i18n')
export const LANGS = ['en', 'ar', 'de', 'es', 'fr', 'hi', 'it', 'ja', 'ko', 'pt-BR', 'ru', 'tr', 'zh-CN']
export const loadCatalog = (lang) => JSON.parse(fs.readFileSync(path.join(catalogDir, `${lang}.json`), 'utf8'))
export const loadOriginals = () => JSON.parse(fs.readFileSync(path.join(here, 'i18n-english-originals.json'), 'utf8'))
const names = (s) => s.replace(/\{\w+\}/g, '{}')

/** Ids whose English differs from the original wording (parameter names are free: the code and the message agree on them elsewhere). */
export function templateMismatches(en = loadCatalog('en'), originals = loadOriginals()) {
  const bad = []
  for (const [id, orig] of Object.entries(originals.templates)) {
    if (!(id in en)) bad.push({ id, now: null, was: orig })
    else if (names(en[id]) !== names(orig)) bad.push({ id, now: en[id], was: orig })
  }
  return bad
}

/** Typography damage a mechanical edit leaves, judged per language: a doubled space (parameters masked), a space before a comma or before a full stop that ends a sentence, a space before ; ? ! : (French
 *  writes those with a space), a space just inside brackets or inside a pair of quotes. A space before a file extension ("a .csv file") is not a full stop. */
export function typographyProblems(lang, catalog, ids) {
  const out = []
  for (const id of ids) {
    const v = catalog[id]
    if (typeof v !== 'string') continue
    const masked = v.replace(/\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g, (m) => m.replace(/ /g, '_'))
    const p = []
    if (/\S {2,}\S/.test(masked)) p.push('doubled space')
    if (/\S ,/.test(v)) p.push('space before a comma')
    if (/\S \.(?:\s|$)/.test(v)) p.push('space before a full stop')
    if (lang !== 'fr' && /\S [;?!:](?:\s|$)/.test(v)) p.push('space before ; ? ! :')
    if (/\( \S| \)/.test(v)) p.push('space inside brackets')
    if (/“ [^”]*”|“[^”]* ”|„ [^“]*“|„[^“]* “/.test(v)) p.push('space inside quotes')
    if (p.length) out.push({ lang, id, problems: p, value: v })
  }
  return out
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const bad = templateMismatches()
  const o = loadOriginals()
  console.log(`English check: ${Object.keys(o.templates).length} templates and ${o.renders.length} plural renders pinned; mismatches: ${bad.length}`)
  for (const b of bad.slice(0, 60)) console.log(`  ${b.id}\n    now  ${JSON.stringify(b.now)}\n    was  ${JSON.stringify(b.was)}`)
  process.exit(bad.length ? 1 : 0)
}

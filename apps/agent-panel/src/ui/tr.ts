// SPDX-License-Identifier: AGPL-3.0-only
// The panel's words in the person's language (R101 UI-9): the browser's own catalogs (src/i18n/*.json, the 13 languages) through the browser's own `t`. The language is the
// browser's Settings > Languages choice: desktop/agent/panel.cjs sends it with the appearance settings (`language`), `applyAppearance` hands it here, and a switch re-renders every component that
// reads `useTr()` without a reload. Until the shell has told the panel (a test, an older shell), the language is the system's, and English where the system's is not shipped.
//
//   const tr = useTr();               // in a component: re-renders when the language changes
//   tr('al.title')                    // an id of en.json; {count, plural, ...} and {name} parameters as everywhere in the browser
//
// Message ids live ONLY in the catalogs (en.json is the source); a literal English string in a feature that has been converted fails features/noLiterals.test.ts (it lists the converted feature folders).
import { createElement, Fragment, type ReactNode } from 'react'
import { applyLanguageSetting, currentLocale, setLocale, t as translate, useT, type MessageId } from '@browser/i18n'
import { resolveLocale } from '@browser/i18n/locales'
import type { Say, SayValue } from '@contracts'
import { isolate } from './bidi'
import { controlLabelText } from './labelText'

export type { MessageId }
export const tr = translate
export const useTr = useT
export { currentLocale }
/** A word of a sentence, standing alone ("needs you" -> "Needs you"); scripts without letter case are left as they are. */
export const capital = (s: string): string => s.charAt(0).toLocaleUpperCase(currentLocale()) + s.slice(1)

/** Strings kept in module-level tables (a list of starters, a reason table) are worded when the page loads, so a LATER switch of the language reloads the panel (the browser's own rule, i18n applyLanguageSetting:
 *  a page is built in one language; its state lives in the main process). main.tsx turns this on once the first language is applied; tests and the dev page keep the in-place switch. */
let reloadOnSwitch = false
export function reloadOnLanguageSwitch(): void { reloadOnSwitch = true }

/** Applies the browser's language setting ('system' or a language code); anything that is not text means the system's language. */
export function applyPanelLanguage(setting: unknown): void {
  const system = typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en'
  const text = typeof setting === 'string' ? setting : undefined
  const target = resolveLocale(text, system)
  if (reloadOnSwitch && target !== currentLocale()) { void applyLanguageSetting(text); return }
  void setLocale(target)
}

const HOLE_OPEN = '\uE000'
const HOLE_CLOSE = '\uE001'
/** A sentence with parts that are not text (a bold name, a link, an icon): ONE catalog message, the parts are named parameters ("Forked from {link}") and land wherever the language's word order puts them. */
export function trRich(id: MessageId, params: Record<string, ReactNode>): ReactNode {
  const flat: Record<string, string | number> = {}
  const nodes: ReactNode[] = []
  for (const [k, v] of Object.entries(params)) {
    if (typeof v === 'string' || typeof v === 'number') flat[k] = v
    else if (v === null || v === undefined || typeof v === 'boolean') flat[k] = ''
    else { flat[k] = HOLE_OPEN + nodes.length + HOLE_CLOSE; nodes.push(v) }
  }
  const text = translate(id, flat)
  if (!nodes.length) return text
  return text.split(new RegExp(HOLE_OPEN + '(\\d+)' + HOLE_CLOSE)).map((part, i) => (i % 2 ? createElement(Fragment, { key: i }, nodes[Number(part)]) : part))
}

/** One parameter of a sentence of the core (agent-core src/say.ts): data, or another sentence, or a list of them (read joined by a space). Null when a nested sentence is not in the catalog. */
function sayValue(v: SayValue): string | number | null {
  if (typeof v === 'string' || typeof v === 'number') return v
  if (Array.isArray(v)) {
    const parts = v.map(sayValue)
    return parts.some((p) => p === null) ? null : parts.map(String).filter(Boolean).join(' ')
  }
  return sayWords(v as Say)
}
/** 17 Dec (founder: "Did not click generic"): accessibility roles that are no word for a person. A chat saved before the core said "an element on the page" (agent-core summary.ts) still holds them. */
const NO_WORD_ROLE = /^\s*(?:generic|none|presentation|unknown)\s*$/i
function sayWords(s: Say): string | null {
  // DSNB11 3: a page control's name is quoted by these two sentences; it is shown without icon-font glyphs and without a doubled name (display only; the core's own label is untouched)
  if ((s.id === 'say.el.named' || s.id === 'say.el.name_only') && typeof s.p?.name === 'string') {
    const name = controlLabelText(s.p.name)
    if (!name) return s.id === 'say.el.named' ? sayWords({ id: 'say.el.role', p: { role: s.p.role ?? '' } }) : null
    if (name !== s.p.name) s = { ...s, p: { ...s.p, name } }
  }
  if (s.id === 'say.el.role' && typeof s.p?.role === 'string' && NO_WORD_ROLE.test(s.p.role)) return sayWords({ id: 'say.el.on_page' })
  if (s.id === 'say.el.named' && typeof s.p?.role === 'string' && NO_WORD_ROLE.test(s.p.role)) s = { ...s, p: { ...s.p, role: { id: 'say.el.generic' } } }
  const params: Record<string, string | number> = {}
  for (const [k, v] of Object.entries(s.p ?? {})) {
    let x = sayValue(v)
    if (x === null) return null
    // a control's role comes from the page's accessibility tree in English ("button"): in another language it is the plain noun of that language ("Schaltfläche")
    if (k === 'role' && typeof x === 'string' && currentLocale() !== 'en') {
      const id = `ax.role.${x.toLowerCase()}` as MessageId
      const word = translate(id)
      if (word !== id) x = word
    }
    // R101 RA-4: what the sentence quotes (a site, the person's own words, a title) is isolated when it is written right-to-left, so an Arabic request inside an English sentence keeps its own order
    params[k] = typeof x === 'string' ? isolate(x) : x
  }
  const text = translate(s.id as MessageId, params)
  return text === s.id ? null : text
}

/** A sentence of the core in the person's language: its id through the catalogs, with the parameters (a host, a control's label, a count, another sentence). A row stored before ids existed, an id this
 *  panel does not know, or a parameter it cannot word shows `fallback`, the English the core wrote beside it. */
export function sayText(said: Say | undefined, fallback: string): string {
  return (said ? sayWords(said) : null) ?? fallback
}

/** A list in the language's own words ("a, b and c"). */
export function listOf(parts: readonly string[]): string {
  try {
    return new Intl.ListFormat(currentLocale(), { style: 'long', type: 'conjunction' }).format(parts)
  } catch {
    return parts.join(', ')
  }
}

/** The comma of a list, where it is not ", ". (Intl's own list without an "and", type 'unit', is no use here: it puts nothing but a space between the items in Russian, Turkish, Japanese and Korean, and
 *  nothing at all in Chinese.) */
const LIST_COMMA: Readonly<Record<string, string>> = { ar: '، ', ja: '、', 'zh-CN': '、' }

/** A run of short facts or names in the language's own comma ("31 allowed, 8 asked you, 2 blocked"): no "and". */
export function listFacts(parts: readonly string[]): string {
  return parts.join(LIST_COMMA[currentLocale()] ?? ', ')
}

// SPDX-License-Identifier: AGPL-3.0-only
// No number with an English unit in the panel's source (Beta 15: "14 days" stood in English in every language, also on the button that grants access). A time goes through ui/units.ts, a counted
// thing (steps, sites) through a plural sentence of the catalog.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '..')
const UNIT = '(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|h|days?|d|weeks?|months?|years?|times?|steps?)'
/** A value followed by an English unit in a template (`${days} days`), or a written number with one in a string ('24 hours'). */
const IN_TEMPLATE = new RegExp(String.raw`\$\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\} ?${UNIT}(?![\w’-])`)
const IN_STRING = new RegExp(String.raw`(['"\x60])(?:[^'"\x60\n]*\s)?\d+ ${UNIT}(?![\w’-])[^'"\x60\n]*\1`)
/** An English ending chosen in the code (`site${n === 1 ? '' : 's'}`, plural(n, 'site'), n === 1 ? 'was' : 'were'): a counted thing is a plural sentence of the catalog. */
const IN_ENDING = /(?:===|!==|>) ?1\)? \? ''? ?: '(?:s|es|ies)'|(?:===|!==|>) ?1\)? \? '(?:s|y|ies|is|was|has|it|its|were|are)' : '(?:|s|y|ies|are|were|have|they|their|was|is)'|\bplural\([^)]*, '[a-z ]+'/
/** Not shown to a person, or words that are the same thing as data. A new entry needs a reason; a sentence goes to the catalog, a unit to ui/units.ts. */
const NOT_SHOWN: Readonly<Record<string, string>> = { 'features/quarantine/HeldEffects.tsx': 'marked i18n-ignore there' }
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'dev' ? [] : files(path.join(dir, e.name))) : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$|fixture|\.d\.ts$/i.test(e.name) ? [path.join(dir, e.name)] : []))
const code = (line: string): string => line.replace(/\/\*.*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/, '$1')
export const offenders = (): string[] => files(ROOT).flatMap((f) => {
  let inComment = false
  return readFileSync(f, 'utf8').split(/\r?\n/).flatMap((raw, i) => {
    let line = raw
    if (inComment) { const end = line.indexOf('*/'); if (end < 0) return []; line = line.slice(end + 2); inComment = false }
    line = code(line); const open = line.indexOf('/*'); if (open >= 0) { inComment = true; line = line.slice(0, open) }
    if (!IN_TEMPLATE.test(line) && !IN_STRING.test(line) && !IN_ENDING.test(line)) return []
    const at = `${path.relative(ROOT, f)}`
    return NOT_SHOWN[at] ? [] : [`${at}:${i + 1} ${line.trim().slice(0, 170)}`]
  })
})

describe('no number with an English unit in the source', () => {
  it('knows one when it sees it', () => {
    for (const bad of ['`${d} days`', "'24 hours'", "`${n} minute${n === 1 ? '' : 's'} ago`", '`${n} min ago`', "h === 1 ? 'hour' : `${h} hours`"]) expect(IN_TEMPLATE.test(bad) || IN_STRING.test(bad), bad).toBe(true)
    for (const bad of ["`file${n === 1 ? '' : 's'}`", "n === 1 ? 'was' : 'were'", "result === 1 ? 'y' : 'ies'", "plural(hosts, 'site')"]) expect(IN_ENDING.test(bad), bad).toBe(true)
    for (const good of ["tr('pn.n.site', { count })", "n === 1 ? tr('a') : tr('b')", "s > 1 ? 'premium' : 'fast'"]) expect(IN_ENDING.test(good), good).toBe(false)
    for (const good of ["unitWords(d, 'day')", '`${m}:${s}`', "tr('al.n.step', { count })", '`${value}ms`', "'24h'"]) expect(IN_TEMPLATE.test(good) || IN_STRING.test(good), good).toBe(false)
  })
  it('finds none', () => { expect(offenders()).toEqual([]) })
})

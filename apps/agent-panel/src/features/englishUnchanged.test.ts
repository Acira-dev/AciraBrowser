// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// English is provably what it was (UI-PASS 3): the ~2,700 panel sentences UI-PASS 2 moved into the catalog are compared with the wording the source had before the move, and the 12 translations of the
// moved ids are checked for the typography damage a mechanical edit leaves (stray spaces). See scripts/i18n-english-check.mjs. No test of a screen is weakened by this: it is the second line.
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain ESM script, shared with the command line
import { LANGS, loadCatalog, loadOriginals, templateMismatches, typographyProblems } from '../../scripts/i18n-english-check.mjs'
import { format } from '@browser/i18n/format'

type Originals = { templates: Record<string, string>; renders: Array<{ id: string; cases: Array<{ params: Record<string, string | number>; expected: string }> }> }
const originals = loadOriginals() as Originals

describe('English wording of the moved strings', () => {
  it('every moved string reads exactly as the source wrote it', () => {
    const bad = templateMismatches(loadCatalog('en'), originals) as Array<{ id: string; now: string | null; was: string }>
    expect(bad.map((b) => `${b.id}: now ${JSON.stringify(b.now)} was ${JSON.stringify(b.was)}`)).toEqual([])
  })

  it('plural sentences render as before for 0, 1, 2 and more', () => {
    const en = loadCatalog('en') as Record<string, string>
    const bad: string[] = []
    for (const r of originals.renders) for (const c of r.cases) {
      const got = format('en', en[r.id] ?? '', c.params)
      if (got !== c.expected) bad.push(`${r.id} ${JSON.stringify(c.params)}: got ${JSON.stringify(got)} want ${JSON.stringify(c.expected)}`)
    }
    expect(bad).toEqual([])
  })

  it('the translations of the moved ids carry no stray spaces (doubled, before punctuation, inside quotes or brackets)', () => {
    const ids = Object.keys(originals.templates).concat(originals.renders.map((r) => r.id))
    const problems = (LANGS as string[]).flatMap((l) => typographyProblems(l, loadCatalog(l), ids) as Array<{ lang: string; id: string; problems: string[]; value: string }>)
    expect(problems.map((p) => `${p.lang} ${p.id} [${p.problems.join(', ')}] ${JSON.stringify(p.value).slice(0, 90)}`)).toEqual([])
  })
})

// A parameter the code passes must be in the message and the other way round: a part (a button, a link, a second sentence) passed to a message that does not name it silently disappears.
describe('parameters of the moved strings', () => {
  it('every parameter a tr / trRich call passes is named by its English message, and every name the message holds is passed', async () => {
    const { readdirSync, readFileSync } = await import('node:fs')
    const path = await import('node:path')
    const ts = (await import('typescript')).default
    const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
    const src = path.resolve(here, '..')
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (['node_modules', 'dist', 'dev'].includes(e.name) ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]))
    const en = loadCatalog('en') as Record<string, string>
    const names = (m: string): string[] => {
      const out: string[] = []
      // a name is followed by } or a comma; a plural's own sentence ({Found # login …}) starts with a word too and is not one
      const re = /\{(\w+)(?=\s*[,}])/g
      let x: RegExpExecArray | null
      while ((x = re.exec(m))) out.push(x[1])
      return out
    }
    const bad: string[] = []
    let checked = 0
    for (const file of walk(src).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.|\.d\.ts$|[\/]ipc[\/]mock\.ts$/.test(f))) {
      const text = readFileSync(file, 'utf8')
      const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
      const visit = (n: import('typescript').Node): void => {
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && /^(tr|trRich)$/.test(n.expression.text) && n.arguments.length >= 1 && ts.isStringLiteralLike(n.arguments[0])) {
          const id = n.arguments[0].text
          const msg = en[id]
          const arg = n.arguments[1]
          if (msg !== undefined && /^(pn|agentbox|glow)\./.test(id)) {
            const passed = arg && ts.isObjectLiteralExpression(arg) ? arg.properties.map((p) => (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : '?')) : arg ? ['?'] : []
            if (!passed.includes('?')) {
              checked++
              const held = new Set(names(msg))
              const extra = passed.filter((p) => !held.has(p))
              const missing = [...held].filter((h) => !passed.includes(h))
              if (extra.length || missing.length) bad.push(`${path.relative(src, file)}: ${id} passes [${passed.join(',')}] message holds [${[...held].join(',')}]`)
            }
          }
        }
        ts.forEachChild(n, visit)
      }
      visit(sf)
    }
    expect(checked).toBeGreaterThan(1500)
    expect(bad).toEqual([])
  })
})

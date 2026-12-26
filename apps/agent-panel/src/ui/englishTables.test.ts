// SPDX-License-Identifier: AGPL-3.0-only
// No English word in a table of words (Beta 15: "from your message" stood in English on every rule that came from a chat, between neighbours that were translated). Two kinds of table are read:
// one declared as Record<..., string>, and one whose other values are asked from the catalog. A value there is tr(...), or a name that is the same in every language.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '..')
/** Names that are not translated. */
const NAMES = new Set(['PDF', 'Codex', 'opencode', 'Google', 'Microsoft', 'GitHub', 'Anthropic', 'OpenAI', 'OpenRouter', 'DuckDuckGo', 'Bing', 'Free', 'Plus', 'Pro', 'Team'])
/** Fields that are read by the code, not by a person. */
const FIELDS = new Set(['id', 'key', 'keys', 'kind', 'tone', 'value', 'icon', 'type', 'state', 'action'])
/** Tables nobody reads as words, or that are used for English only. A new entry needs its reason. */
const NOT_WORDS: Readonly<Record<string, string>> = {
  'chat/attachments.ts': 'file types (image/png)',
  'features/model/connectHost.tsx': 'commands a person types in a terminal',
  'features/quarantine/HeldEffects.tsx': 'marked i18n-ignore there',
  'features/quarantine/QuarantineLine.tsx': 'the second half of a message id',
  'features/vault/VaultSignIns.tsx': 'message ids',
  'features/replay/ReplayView.tsx': 'English verbs, read only while the language is English',
  'run/format.ts': 'English names of elements, read only while the language is English',
  'settings/pages.ts': 'page ids',
}

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'dev' ? [] : files(path.join(dir, e.name))) : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$|fixture|\.d\.ts$/i.test(e.name) && e.name !== 'mock.ts' ? [path.join(dir, e.name)] : []))
const inner = (n: ts.Expression): ts.Expression => (ts.isAsExpression(n) || ts.isParenthesizedExpression(n) || ts.isSatisfiesExpression(n) ? inner(n.expression) : n)

/** The bare words found in the tables of one source text: `line key=words`. */
export function bareWords(source: string, name = 'x.tsx'): string[] {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const found: string[] = []
  const visit = (n: ts.Node): void => {
    if (ts.isObjectLiteralExpression(n)) {
      const fields = n.properties.filter(ts.isPropertyAssignment).map((p) => ({ key: p.name.getText(file), value: inner(p.initializer) }))
      const asked = fields.filter((f) => ts.isCallExpression(f.value) && /^(?:tr|t|trRich|qn)$/.test(f.value.expression.getText(file))).length
      let owner: ts.Node = n.parent
      while (ts.isAsExpression(owner) || ts.isParenthesizedExpression(owner) || ts.isArrowFunction(owner)) owner = owner.parent
      const type = (ts.isVariableDeclaration(owner) ? owner.type?.getText(file) ?? '' : '') + (ts.isAsExpression(n.parent) ? n.parent.type.getText(file) : '')
      const ofStrings = /Record<[\s\S]*string>+$/.test(type)
      const besideAsked = asked >= 2 && fields.every((f) => ts.isStringLiteralLike(f.value) || ts.isCallExpression(f.value))
      if (fields.length > 1 && (ofStrings || besideAsked)) {
        for (const f of fields) {
          if (!ts.isStringLiteralLike(f.value) || !/[A-Za-z]{2}/.test(f.value.text) || NAMES.has(f.value.text) || (!ofStrings && FIELDS.has(f.key))) continue
          found.push(`${file.getLineAndCharacterOfPosition(f.value.getStart(file)).line + 1} ${f.key}=${f.value.text}`)
        }
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(file)
  return found
}

describe('no English word in a table of words', () => {
  it('knows one when it sees it', () => {
    expect(bareWords("const L: Record<Source, string> = { user: tr('a'), from_message: 'from your message' }")).toEqual(['1 from_message=from your message'])
    expect(bareWords("const L = { a: tr('a'), b: tr('b'), c: 'Off' }")).toEqual(['1 c=Off'])
    expect(bareWords("const w = ({ timeout: 'was too slow for', other: tr('b') } as Record<string, string>)[x]")).toEqual(['1 timeout=was too slow for'])
    expect(bareWords("const L = { id: 'news', title: tr('a'), text: tr('b') }")).toEqual([])
    expect(bareWords("const L: Record<string, string> = { pdf: 'PDF', csv: tr('a') }")).toEqual([])
  })
  it('finds none', () => {
    const left = files(ROOT).flatMap((f) => {
      const at = path.relative(ROOT, f).split(path.sep).join('/')
      return NOT_WORDS[at] ? [] : bareWords(readFileSync(f, 'utf8'), f).map((w) => `${at}:${w}`)
    })
    expect(left).toEqual([])
  })
})

// SPDX-License-Identifier: AGPL-3.0-only
// Moves the panel's literal UI strings into the browser's catalog and rewrites them as tr('id') calls (UI-PASS 2).
//   node apps/agent-panel/scripts/i18n-convert.mjs <file|dir>… [--dry]
// The browser's own scanner (scripts/i18n-scan.mjs, sentences on) decides WHAT is a user-visible literal; this decides HOW to write it back:
//   JSX text -> {tr('id')}; a string in a JSX attribute -> {tr('id')}; any other literal -> tr('id'); a template with ${expr} -> tr('id', { name: expr }) and the sentence "{name}" in one id.
// Left alone and listed as MANUAL: text mixed with {expressions} or other elements, a literal compared with ===, a literal at MODULE level (tr would run before the language is known: make it a function).
// Identical English text reuses the id it already has (already translated). New ids are "pn.<file>.<words>"; they are added to en.json and listed in .scratch/ui2/new-ids.json for the translators.
// Line endings are preserved byte for byte (several panel files mix LF and CRLF).
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
const ts = createRequire(import.meta.url)('typescript')
const here = path.dirname(fileURLToPath(import.meta.url))
const panel = path.resolve(here, '..')
const browser = path.resolve(panel, '../..')
const { scanSource } = await import(pathToFileURL(path.join(browser, 'scripts/i18n-scan.mjs')).href)
const catalogPath = path.join(browser, 'src/i18n/en.json')
const pendingPath = path.resolve(panel, '../../.scratch/ui2/new-ids.json')
const slash = (v) => v.split(path.sep).join('/')
const args = process.argv.slice(2)
const dry = args.includes('--dry')
const inputs = args.filter((a) => !a.startsWith('--'))
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (['node_modules', 'dist', 'dev'].includes(e.name) ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]))
const files = inputs.flatMap((i) => (fs.statSync(i).isDirectory() ? walk(i) : [i])).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.|\.d\.ts$|\/ipc\/mock\.ts$/.test(f.split(path.sep).join('/')))
const en = JSON.parse(fs.readFileSync(catalogPath, 'utf8'))
const byText = new Map()
for (const [id, text] of Object.entries(en)) if (!byText.has(text)) byText.set(text, id)
let pending = {}
try { pending = JSON.parse(fs.readFileSync(pendingPath, 'utf8')) } catch { /* first run */ }
const camel = (words) => words.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w)).join('')
const area = (file) => {
  const parts = slash(file).replace(/\.[^.]+$/, '').split('/')
  const base = parts.pop()
  const dir = parts.pop()
  const pick = base === 'index' || base === dir ? dir : dir && /^(features|src|app)$/.test(dir) ? base : `${dir}.${base}`
  return pick.replace(/[^A-Za-z0-9.]+/g, '').replace(/^./, (c) => c.toLowerCase())
}
const idFor = (file, text) => {
  if (byText.has(text)) return byText.get(text)
  const words = text.toLowerCase().replace(/\{\w+\}/g, ' ').replace(/[^a-z0-9 ]+/g, ' ').trim().split(/\s+/).slice(0, 5).filter(Boolean)
  const base = `pn.${area(file)}.${camel(words) || 'text'}`
  let id = base
  let n = 2
  while (id in en) id = base + n++
  en[id] = text
  pending[id] = text
  byText.set(text, id)
  return id
}
const ENT = { apos: "'", quot: '"', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', amp: '&', nbsp: ' ', middot: '·', hellip: '…', mdash: '—', ndash: '–', times: '×', rarr: '→', larr: '←', bull: '•' }
const decode = (v) => v.replace(/&(\w+);|&#(\d+);/g, (m, n, d) => (d ? String.fromCharCode(+d) : n in ENT ? ENT[n] : m))
/** The text React shows for JSX text: each line trimmed, the non-empty lines joined by one space, the first line's lead and the last line's tail kept. */
const cleanText = (raw) => {
  const ls = raw.split(/\r\n|\n|\r/)
  let last = 0
  ls.forEach((l, i) => { if (/[^ \t]/.test(l)) last = i })
  let out = ''
  ls.forEach((line, i) => {
    let l = line.replace(/\t/g, ' ')
    if (i !== 0) l = l.replace(/^ +/, '')
    if (i !== ls.length - 1) l = l.replace(/ +$/, '')
    if (l) { if (i !== last) l += ' '; out += l }
  })
  return decode(out).replace(/\s+/g, ' ')
}
const q = (v) => JSON.stringify(v)
let total = 0
let manualTotal = 0
for (const file of files) {
  const rel = slash(path.relative(path.resolve(panel, '../..'), path.resolve(file)))
  let text = fs.readFileSync(file, 'utf8')
  const kind = /\.tsx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind)
  const found = scanSource(rel, text, { sentences: true, phrases: true })
  if (!found.length) continue
  const lines = text.split('\n')
  const lineOf = (n) => source.getLineAndCharacterOfPosition(n.getStart()).line + 1
  const nodeAt = (start, end) => {
    let hit = null
    const v = (n) => { if (n.getStart() === start && n.getEnd() === end) hit = hit ?? n; if (!hit) ts.forEachChild(n, v) }
    v(source)
    return hit
  }
  const inFunction = (n) => { for (let p = n.parent; p; p = p.parent) if (ts.isFunctionLike(p)) return true; return false }
  const nameOf = (expr, used) => {
    const t = expr.getText()
    const base = /\.length\s*$/.test(t) || /^Math\./.test(t) ? 'count' : (t.match(/([A-Za-z_]\w*)\W*$/) || [0, 'value'])[1]
    let name = base
    let i = 2
    while (used.has(name)) name = base + i++
    used.add(name)
    return name
  }
  const edits = []
  const manual = []
  const doneParents = new Set()
  const note = (n, why) => manual.push(`${rel}:${lineOf(n)} ${why} ${n.getText().replace(/\s+/g, ' ').slice(0, 70)}`)
  for (const f of found) {
    const node = nodeAt(f.start, f.end)
    if (!node) { manual.push(`${rel}:${f.line} (no node) ${f.text}`); continue }
    const par = node.parent
    if (ts.isJsxText(node)) {
      const sibs = par.children || []
      const rich = sibs.some((c) => (ts.isJsxExpression(c) && c.expression && !((ts.isStringLiteral(c.expression) || ts.isNoSubstitutionTemplateLiteral(c.expression)) && !c.expression.text.trim())) || ts.isJsxElement(c) || ts.isJsxFragment(c))
      if (!rich) {
        const raw = node.getText()
        const lead = raw.match(/^\s*/)[0]
        const trail = raw.match(/\s*$/)[0]
        const inner = cleanText(raw.slice(lead.length, raw.length - trail.length))
        edits.push([node.getStart(), node.getEnd(), (id) => `${lead}{tr(${q(id)})}${trail}`, inner])
        continue
      }
      if (doneParents.has(par)) continue
      doneParents.add(par)
      const used = new Set()
      const params = []
      let message = ''
      for (const c of sibs) {
        if (ts.isJsxText(c)) message += cleanText(text.slice(c === sibs[0] ? c.getStart() : c.pos, c.end))
        else if (ts.isJsxExpression(c)) {
          if (!c.expression) continue
          if (ts.isStringLiteral(c.expression) || ts.isNoSubstitutionTemplateLiteral(c.expression)) { message += c.expression.text; continue }
          const name = nameOf(c.expression, used)
          params.push(`${name}: ${c.expression.getText()}`)
          message += `{${name}}`
        } else {
          const tag = ts.isJsxElement(c) ? c.openingElement.tagName : ts.isJsxSelfClosingElement(c) ? c.tagName : null
          let base = tag ? tag.getText().replace(/[^A-Za-z0-9]/g, '') : 'part'
          base = base.replace(/^./, (x) => x.toLowerCase())
          let name = base
          let i = 2
          while (used.has(name)) name = base + i++
          used.add(name)
          params.push(`${name}: ${c.getText()}`)
          message += `{${name}}`
        }
      }
      message = message.replace(/\s+/g, ' ')
      if (/[{}]/.test(message.replace(/\{\w+\}/g, ''))) { note(node, 'BRACES'); continue }
      edits.push([sibs[0].getStart(), sibs[sibs.length - 1].getEnd(), (id) => `{trRich(${q(id)}, { ${params.join(', ')} })}`, message])
      continue
    }
    if (ts.isTemplateExpression(node)) {
      const used = new Set()
      const params = []
      let message = node.head.text
      let bad = false
      const SUFFIX = /^\(?\s*([\w.$?\[\]()]+?)\s*(?:===|==|!==)\s*1\s*\?\s*(['"])\2\s*:\s*(['"])(\w{1,3})\3\s*\)?$/
      const SUFFIX_NEG = /^\(?\s*([\w.$?\[\]()]+?)\s*(?:!==|!=)\s*1\s*\?\s*(['"])(\w{1,3})\2\s*:\s*(['"])\4\s*\)?$/
      const spans = node.templateSpans
      for (let i = 0; i < spans.length; i++) {
        const span = spans[i]
        const ex = span.expression.getText()
        const m = ex.match(SUFFIX) || (ex.match(SUFFIX_NEG) && [ex, ex.match(SUFFIX_NEG)[1], '', '', ex.match(SUFFIX_NEG)[3]])
        if (m) {
          const prev = spans[i - 1]
          const count = m[1].replace(/^\(+|\)+$/g, '')
          if (prev && prev.expression.getText().replace(/^\(+|\)+$/g, '') === count) {
            const pname = nameOf(prev.expression, new Set()) // same name the previous span got
            const lit = spans[i - 1].literal.text
            const stem = message.slice(0, message.length - ('{' + pname + '}' + lit).length)
            if (message.endsWith('{' + pname + '}' + lit)) {
              message = stem + '{' + pname + ', plural, one {# ' + lit.trim() + '} other {# ' + lit.trim() + m[4] + '}}' + span.literal.text
              continue
            }
          }
          bad = true
          break
        }
        const name = nameOf(span.expression, used)
        params.push(name + ': ' + ex)
        message += '{' + name + '}' + span.literal.text
      }
      if (bad) { note(node, 'PLURAL'); continue }
      if (/[{}]/.test(message.replace(/\{\w+, plural, one \{[^{}]*\} other \{[^{}]*\}\}/g, '').replace(/\{\w+\}/g, ''))) { note(node, 'BRACES'); continue }
      const inAttr = ts.isJsxExpression(par) && ts.isJsxAttribute(par.parent)
      edits.push([node.getStart(), node.getEnd(), (id) => `tr(${q(id)}, { ${params.join(', ')} })`, message, inAttr])
      continue
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (/[{}]/.test(node.text)) { note(node, 'BRACES'); continue }
      if (ts.isBinaryExpression(par) && /^[!=]==?$/.test(par.operatorToken.getText())) { note(node, 'COMPARED'); continue }
      if (ts.isCaseClause(par) || ts.isLiteralTypeNode(par) || ts.isElementAccessExpression(par)) { note(node, 'KEY'); continue }
      if (ts.isJsxAttribute(par)) edits.push([node.getStart(), node.getEnd(), (id) => `{tr(${q(id)})}`, node.text])
      else edits.push([node.getStart(), node.getEnd(), (id) => `tr(${q(id)})`, node.text])
      continue
    }
    note(node, 'OTHER')
  }
  manualTotal += manual.length
  if (!edits.length) { for (const m of manual) console.log('   MANUAL ' + m); continue }
  let out = text
  // an edit inside another one (a word of an element that became a parameter of a sentence) waits for the next run
  const kept = []
  for (const e of edits.sort((a, b) => a[0] - b[0] || b[1] - a[1])) { const prev = kept[kept.length - 1]; if (prev && e[0] >= prev[0] && e[1] <= prev[1]) continue; kept.push(e) }
  edits.length = 0
  edits.push(...kept)
  for (const [start, end, make, english] of [...kept].reverse()) out = out.slice(0, start) + make(idFor(rel, english)) + out.slice(end)
  // the import of tr (and trRich)
  const needRich = out.includes('trRich(')
  const uiTr = path.relative(path.dirname(file), path.join(panel, 'src/ui/tr')).split(path.sep).join('/')
  const spec = uiTr.startsWith('.') ? uiTr : './' + uiTr
  const hasTr = /import\s*\{[^}]*\btr\b[^}]*\}\s*from\s*['"][^'"]*\/tr['"]/.test(out) && (!needRich || /import\s*\{[^}]*\btrRich\b[^}]*\}\s*from\s*['"][^'"]*\/tr['"]/.test(out))
  if (!hasTr) {
    const existing = out.match(/import\s*\{([^}]*)\}\s*from\s*(['"][^'"]*\/ui\/tr['"]|['"]\.\/tr['"])/)
    if (existing) out = out.replace(existing[0], existing[0].replace(`{${existing[1]}}`, `{ ${[...new Set(['tr', ...(needRich ? ['trRich'] : []), ...existing[1].split(',').map((x) => x.trim()).filter(Boolean)])].join(', ')} }`))
    else {
      const imports = [...out.matchAll(/^import[\s\S]*?from\s+['"][^'"]+['"]\s*;?[ \t]*\r?$/gm)]
      const last = imports.pop()
      const nl = out.includes('\r\n') && /\r\n/.test(out.slice(0, 400)) ? '\r\n' : '\n'
      const statement = `import { tr${needRich ? ', trRich' : ''} } from '${spec}'`
      if (last) out = out.slice(0, last.index + last[0].length) + nl + statement + out.slice(last.index + last[0].length)
      else out = statement + nl + out
    }
  }
  total += edits.length
  console.log(`${rel}: ${edits.length} converted, ${manual.length} manual`)
  for (const m of manual) console.log('   MANUAL ' + m)
  if (!dry) fs.writeFileSync(file, out)
}
console.log(`converted ${total}, manual ${manualTotal}${dry ? ' (dry)' : ''}`)
if (!dry) {
  fs.writeFileSync(catalogPath, JSON.stringify(en, null, 2) + '\n')
  fs.mkdirSync(path.dirname(pendingPath), { recursive: true })
  fs.writeFileSync(pendingPath, JSON.stringify(pending, null, 2))
}

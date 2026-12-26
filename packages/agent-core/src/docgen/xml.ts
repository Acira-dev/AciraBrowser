// SPDX-License-Identifier: AGPL-3.0-only
// D2: a small, safe XML reader for the OOXML parts we read (docx / pptx text). No DTD, no external entities, no entity
// expansion beyond the five predefined ones and numeric references, so a hostile file cannot blow up. Namespaces are kept as written
// ("w:p", "a:t"): the Office prefixes are fixed by the format.

export interface XNode {
  name: string
  attrs: Record<string, string>
  children: Array<XNode | string>
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }

function decode(s: string): string {
  if (!s.includes('&')) return s
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, g: string) => {
    if (g[0] === '#') {
      const code = g[1] === 'x' || g[1] === 'X' ? Number.parseInt(g.slice(2), 16) : Number.parseInt(g.slice(1), 10)
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return ''
      return String.fromCodePoint(code)
    }
    return ENTITIES[g] ?? m
  })
}

const MAX_DEPTH = 200
const MAX_NODES = 3_000_000

/** Parses an XML string into a tree. Throws on a structurally broken document. */
export function parseXml(xml: string): XNode {
  const root: XNode = { name: '#root', attrs: {}, children: [] }
  const stack: XNode[] = [root]
  let i = 0
  let nodes = 0
  const n = xml.length
  while (i < n) {
    const lt = xml.indexOf('<', i)
    if (lt < 0) {
      const tail = xml.slice(i)
      if (tail.trim()) stack[stack.length - 1]!.children.push(decode(tail))
      break
    }
    if (lt > i) {
      const text = xml.slice(i, lt)
      if (text) stack[stack.length - 1]!.children.push(decode(text))
    }
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4)
      if (end < 0) throw new Error('unterminated comment')
      i = end + 3
      continue
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9)
      if (end < 0) throw new Error('unterminated CDATA')
      stack[stack.length - 1]!.children.push(xml.slice(lt + 9, end))
      i = end + 3
      continue
    }
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2)
      if (end < 0) throw new Error('unterminated declaration')
      i = end + 2
      continue
    }
    if (xml.startsWith('<!', lt)) {
      // DOCTYPE and friends: skipped, never interpreted (no entity definitions are honoured)
      const end = xml.indexOf('>', lt + 2)
      if (end < 0) throw new Error('unterminated declaration')
      i = end + 1
      continue
    }
    // a tag: find its end, honouring quotes inside attribute values
    let j = lt + 1
    let quote = ''
    while (j < n) {
      const c = xml[j]!
      if (quote) {
        if (c === quote) quote = ''
      } else if (c === '"' || c === "'") quote = c
      else if (c === '>') break
      j++
    }
    if (j >= n) throw new Error('unterminated tag')
    const inner = xml.slice(lt + 1, j)
    i = j + 1
    if (inner.startsWith('/')) {
      const name = inner.slice(1).trim()
      const top = stack.pop()
      if (!top || stack.length === 0 || top.name !== name) throw new Error(`mismatched </${name}>`)
      continue
    }
    const selfClosing = inner.endsWith('/')
    const body = selfClosing ? inner.slice(0, -1) : inner
    const m = /^([^\s/>]+)/.exec(body)
    if (!m) throw new Error('empty tag')
    const node: XNode = { name: m[1]!, attrs: {}, children: [] }
    const attrRe = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g
    let a: RegExpExecArray | null
    const rest = body.slice(m[0].length)
    while ((a = attrRe.exec(rest))) node.attrs[a[1]!] = decode(a[3] ?? a[4] ?? '')
    if (++nodes > MAX_NODES) throw new Error('document too large')
    stack[stack.length - 1]!.children.push(node)
    if (!selfClosing) {
      if (stack.length >= MAX_DEPTH) throw new Error('document too deep')
      stack.push(node)
    }
  }
  if (stack.length !== 1) throw new Error('unclosed tags')
  const first = root.children.find((c): c is XNode => typeof c !== 'string')
  if (!first) throw new Error('no root element')
  return first
}

export function elements(node: XNode | undefined, name?: string): XNode[] {
  if (!node) return []
  return node.children.filter((c): c is XNode => typeof c !== 'string' && (name === undefined || c.name === name))
}

export function first(node: XNode | undefined, name: string): XNode | undefined {
  return elements(node, name)[0]
}

/** Every descendant element called `name`, in document order. */
export function descendants(node: XNode | undefined, name: string, out: XNode[] = []): XNode[] {
  if (!node) return out
  for (const c of node.children) {
    if (typeof c === 'string') continue
    if (c.name === name) out.push(c)
    descendants(c, name, out)
  }
  return out
}

export function textOf(node: XNode | undefined): string {
  if (!node) return ''
  let s = ''
  for (const c of node.children) s += typeof c === 'string' ? c : textOf(c)
  return s
}

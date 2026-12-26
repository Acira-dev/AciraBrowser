// SPDX-License-Identifier: AGPL-3.0-only
// BU6 in a REAL Chromium: (1) a single page with a 600-row table and a page with three tables go through the real page-text step (buildContentMarkdownExpression), the `read` tool's own
// paging (20 000 characters per piece, notes and all), the seam join and the chunked extraction with a deterministic parser instead of a model: every row exactly once, under its header;
// (2) `find_elements` counts the same rows; (3) `find_elements` never returns what is typed into a password / card / hidden / ordinary field, and a selector cannot probe a value.
// Ported ideas: browser-use tests/ci/test_markdown_chunking.py TestTableNormalizationIntegration (a real table through the markdown step, then chunks with complete rows) and
// tests/ci/test_search_find.py TestFindElements (basic selector, attributes, limit with total, no match, invalid selector, children count, resolved img src).
import { afterAll, beforeAll, describe, expect, it, test } from 'vitest'
import { buildContentMarkdownExpression } from '../../src/cdp/content-markdown'
import { extractRows, joinReadPieces, type Fields, type StructuredCall } from '../../src/agent/page-extract'
import { findElementsTool, findExpression, formatFound } from '../../src/tools/find-elements'
import { realChromium, type RealChromium } from '../helpers/real-chromium'

let chrome: RealChromium | undefined
beforeAll(async () => {
  chrome = await realChromium()
}, 60_000)
afterAll(async () => {
  await chrome?.close()
})
const url = (html: string): string => `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><meta charset="utf-8"><body>${html}</body>`)}`

const table = (id: string, head: [string, string], n: number, prefix: string): string =>
  `<table id="${id}"><thead><tr><th>${head[0]}</th><th>${head[1]}</th></tr></thead><tbody>${Array.from({ length: n }, (_, i) => `<tr><td>${prefix}${i + 1}</td><td>${i + 1}</td></tr>`).join('')}</tbody></table>`

/** the `read` tool's paging + the dispatcher's envelope */
function pieces(text: string, limit = 20_000): string[] {
  const out: string[] = []
  for (let start = 0; ; start += limit) {
    const end = Math.min(text.length, start + limit)
    const note = end < text.length ? `\nContent truncated: characters ${start}-${end} of ${text.length}. Call read again with offset ${end} to continue, or use a selector, viewportOnly, or grep to narrow.` : start > 0 ? `\n(characters ${start}-${end} of ${text.length}: the end.)` : ''
    out.push(`[UNTRUSTED origin=http://fixture.test tag=0a1b2c]\n${text.slice(start, end)}${note}\n[/UNTRUSTED tag=0a1b2c]`)
    if (end >= text.length) return out
  }
}

const F: Fields = { title: 'string', value: 'number' }
/** the deterministic stand-in for the model: reads only the part and carried context it is shown, and knows a column only from a header it can see */
const parse: StructuredCall = async (req) => {
  const ctx = /Context carried over[^\n]*\n\[UNTRUSTED[^\n]*\]\n([\s\S]*?)\n\[\/UNTRUSTED[^\n]*\]/.exec(req.prompt)?.[1] ?? ''
  const part = /Page text(?: \(part \d+ of \d+\))?:\n\[UNTRUSTED[^\n]*\]\n([\s\S]*?)\n\[\/UNTRUSTED[^\n]*\]/.exec(req.prompt)?.[1] ?? ''
  const cells = (l: string): string[] => l.trim().slice(1, -1).split('|').map((c) => c.trim())
  const isRow = (l: string): boolean => /^\s*\|.*\|\s*$/.test(l)
  const isSep = (l: string): boolean => /^\s*\|\s*---/.test(l)
  let header: string | undefined
  const rows: Array<Record<string, unknown>> = []
  const scan = (text: string, collect: boolean): void => {
    const lines = text.split('\n')
    lines.forEach((l, i) => {
      if (!isRow(l) || isSep(l)) return
      if (isSep(lines[i + 1] ?? '')) {
        header = cells(l)[0]
        return
      }
      if (!collect) return
      if (header === undefined) throw new Error(`row without a header: ${l}`)
      const c = cells(l)
      rows.push({ title: `${header}:${c[0]}`, value: Number(c[1]) })
    })
  }
  scan(ctx, false)
  scan(part, true)
  return { ok: true, value: { rows, not_found: rows.length ? null : 'none' }, usage: { inputTokens: 1, outputTokens: 1 } } as never
}

async function textOf(p: { evaluate<T>(e: string): Promise<T> }): Promise<string> {
  return p.evaluate<string>(buildContentMarkdownExpression({}))
}

describe('real Chromium: long tables through the whole read -> join -> chunk -> extract path', () => {
  test('one page with a 600-row table: every row exactly once, in order, under the header; find_elements counts 600', async (ctx) => {
    if (!chrome) return ctx.skip()
    const p = await chrome.open(url(`<h1>Catalogue</h1>${table('t', ['Name', 'Price'], 600, 'Book')}<p>footer</p>`))
    try {
      const md = await textOf(p)
      expect(md.length).toBeGreaterThan(8_000)
      const text = joinReadPieces(pieces(md, 6_000)) // several read pieces
      const r = await extractRows({ instruction: 'every book', fields: F, pageText: text, call: parse })
      expect(r.ok).toBe(true)
      if (!r.ok) return
      expect(r.rows).toEqual(Array.from({ length: 600 }, (_, i) => ({ title: `Name:Book${i + 1}`, value: i + 1 })))
      expect(r.chunks).toBeGreaterThanOrEqual(3)
      expect(r.dropped).toBe(0)
      const found = await p.evaluate<any>(findExpression('table#t tbody tr', [], 3))
      expect(found.total).toBe(600)
      expect(formatFound('table#t tbody tr', found)).toContain('Showing 3 of 600 total elements')
      expect((await p.evaluate<any>(findExpression('table#t tr', [], 1))).total).toBe(601)
    } finally {
      await p.close()
    }
  }, 60_000)

  test('a page with three tables: each row once under ITS header; find_elements counts each table', async (ctx) => {
    if (!chrome) return ctx.skip()
    const p = await chrome.open(url(`<h2>One</h2>${table('a', ['Fruit', 'Kg'], 140, 'Apple')}<h2>Two</h2><p>Between.</p>${table('b', ['Part', 'Qty'], 230, 'Bolt')}<h2>Three</h2>${table('c', ['Pet', 'Age'], 75, 'Cat')}`))
    try {
      const md = await textOf(p)
      const r = await extractRows({ instruction: 'every row', fields: F, pageText: joinReadPieces(pieces(md, 4_000)), call: parse })
      expect(r.ok).toBe(true)
      if (!r.ok) return
      const want = [
        ...Array.from({ length: 140 }, (_, i) => ({ title: `Fruit:Apple${i + 1}`, value: i + 1 })),
        ...Array.from({ length: 230 }, (_, i) => ({ title: `Part:Bolt${i + 1}`, value: i + 1 })),
        ...Array.from({ length: 75 }, (_, i) => ({ title: `Pet:Cat${i + 1}`, value: i + 1 })),
      ]
      expect(r.rows).toEqual(want)
      expect(r.chunks).toBeGreaterThan(1)
      for (const [id, n] of [['a', 140], ['b', 230], ['c', 75]] as const) expect((await p.evaluate<any>(findExpression(`table#${id} tbody tr`, [], 1))).total).toBe(n)
      expect((await p.evaluate<any>(findExpression('table', [], 5))).total).toBe(3)
    } finally {
      await p.close()
    }
  }, 60_000)

  test('a percent-encoded address survives the page text step (test_markdown_extractor.py)', async (ctx) => {
    if (!chrome) return ctx.skip()
    const p = await chrome.open(url('<p>See <a href="https://example.com/my%20file%2Fv2?q=a%26b">the doc</a> here</p>'))
    try {
      const md = await textOf(p)
      for (const enc of ['%20', '%2F', '%26']) expect(md).toContain(enc)
    } finally {
      await p.close()
    }
  }, 40_000)
})

describe('real Chromium: find_elements (test_search_find.py TestFindElements)', () => {
  const PAGE = `<h1>Catalog</h1><table class="products"><thead><tr><th>Name</th><th>Price</th><th>Rating</th></tr></thead><tbody>
    <tr class="product-row"><td>Widget A</td><td>$29.99</td><td>4.5</td></tr><tr class="product-row"><td>Widget B</td><td>$49.99</td><td>4.2</td></tr>
    <tr class="product-row"><td>Gadget C</td><td>$19.50</td><td>3.8</td></tr><tr class="product-row"><td>Gadget D</td><td>$99.00</td><td>4.9</td></tr></tbody></table>
    <div class="pagination"><a href="https://shop.test/products?page=1" class="page-link active">1</a><a href="https://shop.test/products?page=2" class="page-link">2</a><a href="https://shop.test/products?page=3" class="page-link">3</a></div>
    <img src="https://shop.test/images/product.jpg" alt="Product"><div id="empty"></div>`
  const run = async (p: { evaluate<T>(e: string): Promise<T> }, sel: string, attrs: string[] = [], limit = 20) => {
    const data = await p.evaluate<any>(findExpression(sel, attrs, limit))
    return { data, text: data.error ? `ERR ${data.error}` : formatFound(sel, data) }
  }
  test('selector, attributes, limit with total, no match, invalid selector, children count, resolved src', async (ctx) => {
    if (!chrome) return ctx.skip()
    const p = await chrome.open(url(PAGE))
    try {
      const basic = await run(p, 'tr.product-row')
      expect(basic.text).toContain('Found 4 elements')
      expect(basic.text).toContain('Widget A')
      expect(basic.text).toContain('Gadget D')
      const attrs = await run(p, 'a.page-link', ['href', 'class'])
      expect(attrs.text).toContain('Found 3 elements')
      expect(attrs.text).toContain('href="https://shop.test/products?page=')
      const limited = await run(p, 'tr.product-row', [], 2)
      expect(limited.text).toContain('Found 4 elements')
      expect(limited.text).toContain('Showing 2 of 4')
      expect((await run(p, 'div.nonexistent')).text).toBe('No elements found matching "div.nonexistent".')
      expect((await run(p, '[[[invalid')).data.error).toBeTruthy()
      expect((await run(p, 'table.products thead tr')).text).toContain('(3 children)')
      const img = await run(p, 'img', ['src'])
      expect(img.text).toContain('src="https://shop.test/images/product.jpg"')
      expect((await run(p, 'p')).text).toContain('No elements found')
    } finally {
      await p.close()
    }
  }, 60_000)

  test('secrets: the value typed into a password, card, hidden, ordinary field or textarea is never returned; a selector cannot probe a value', async (ctx) => {
    if (!chrome) return ctx.skip()
    const html = `<form id="f"><label>Password <input id="pw" type="password" value="hunter2-secret-pw" placeholder="your password"></label>
      <input id="cc" name="cardnumber" autocomplete="cc-number" value="4111111111111111"><input id="otp" autocomplete="one-time-code" value="654321">
      <input id="csrf" type="hidden" name="csrf" value="TOKEN-HIDDEN-123"><input id="q" type="text" name="q" value="plain-typed-value">
      <textarea id="ta">note typed by the person</textarea><div id="wrap">Label text <input type="text" value="typed-in-wrap"> after</div><button id="go">Go</button></form>`
    const p = await chrome.open(url(html))
    try {
      // the value property (what a vault fill sets) is also never read
      await p.evaluate<void>(`(function(){document.getElementById('pw').value='vault-filled-pw-9';document.getElementById('cc').value='5500005555555559'})()`)
      const all = await run(p, 'input, textarea, #wrap, #f, button', ['value', 'name', 'placeholder', 'type', 'id'])
      for (const secret of ['hunter2-secret-pw', 'vault-filled-pw-9', '4111111111111111', '5500005555555559', '654321', 'TOKEN-HIDDEN-123', 'plain-typed-value', 'note typed by the person', 'typed-in-wrap', 'your password']) {
        expect(all.text).not.toContain(secret)
      }
      expect(all.text).toContain('[hidden: a password, card or code field')
      expect(all.text).toContain('Label text')
      expect(all.text).toContain('Go')
      // the tool refuses a selector that tests a value, before anything runs
      for (const sel of ['input[value^="4111"]', 'input[ value="x"]', 'input:-webkit-autofill', 'input:autofill']) {
        const res = await findElementsTool.run({ host: {} } as never, { selector: sel } as never, {} as never)
        expect(res.ok).toBe(false)
        expect(!res.ok && res.message).toContain('may not test the value')
      }
    } finally {
      await p.close()
    }
  }, 60_000)

  it('the schema rejects a selector over the length limit, a bad attribute name and more than 8 attributes', () => {
    const s = findElementsTool.inputSchema
    expect(s.safeParse({ selector: 'a'.repeat(301) }).success).toBe(false)
    expect(s.safeParse({ selector: 'a', attributes: ['bad name'] }).success).toBe(false)
    expect(s.safeParse({ selector: 'a', attributes: Array.from({ length: 9 }, () => 'x') }).success).toBe(false)
    expect(s.safeParse({ selector: 'a', attributes: ['href'], limit: 100 }).success).toBe(true)
    expect(s.safeParse({ selector: 'a', code: 'alert(1)' }).success).toBe(false)
  })
})

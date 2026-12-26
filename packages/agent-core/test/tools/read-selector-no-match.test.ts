// SPDX-License-Identifier: AGPL-3.0-only
// EXTRACT4: the REAL `read` tool (tools/observe.ts readTool.run) with a selector that matches nothing. It used to answer "(empty)" (the same word a blank page gets), and `extract` turned that into
// "The page is empty" for a page that was full. Now it says what happened (and flags it for the engine), and every other answer stays as it was.
import { afterEach, describe, expect, it } from 'vitest'
import { disposePageSessions } from '../../src/cdp/page-sessions'
import { readTool } from '../../src/tools/observe'
import { READ_NO_MATCH_TEXT } from '../../src/tools/common'
import { FakeTransport, makeCtx, makeHost, pageResponder, tab as fakeTab } from './fakes'

const hosts: Array<ReturnType<typeof makeHost>> = []
afterEach(() => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
})

async function realRead(value: string, args: Record<string, unknown>): Promise<any> {
  const t = fakeTab('t1', { url: 'https://shop.test/list', title: 'List' })
  const host = makeHost({ tabs: [t], acquire: () => new FakeTransport(pageResponder((m) => (m === 'Runtime.evaluate' ? { result: { value } } : undefined))) })
  hosts.push(host)
  const ctx = makeCtx(host, ['t1'])
  const parsed = readTool.inputSchema.parse({ tab: 't1', ...args })
  return readTool.run(ctx, parsed, await readTool.facts(ctx, parsed))
}

describe('read with a selector (EXTRACT4)', () => {
  it('a selector that matches nothing says so, and is flagged: it does not say "(empty)"', async () => {
    const r = await realRead('', { selector: '.item-cell' })
    expect(r.ok).toBe(true)
    expect(r.data.text).toBe(READ_NO_MATCH_TEXT)
    expect(r.data.noMatch).toBe(true)
    expect(r.data.text).not.toContain('(empty)')
  })

  it('several matches that hold no text (only the count line comes back) say the same', async () => {
    const r = await realRead('[3 elements match the selector]\n\n', { selector: '.item-cell' })
    expect(r.data.text).toBe(READ_NO_MATCH_TEXT)
    expect(r.data.noMatch).toBe(true)
  })

  it('a selector that matches text reads that text, as before (no flag)', async () => {
    const r = await realRead('Mouse A | 10', { selector: '.price' })
    expect(r.data.text).toBe('Mouse A | 10')
    expect(r.data.noMatch).toBeUndefined()
    const many = await realRead('[2 elements match the selector]\n\nA\n\n---\n\nB', { selector: '.row' })
    expect(many.data.text).toContain('2 elements match the selector')
    expect(many.data.noMatch).toBeUndefined()
  })

  it('a page with no text and no selector still says "(empty)" (nothing about a selector)', async () => {
    const r = await realRead('', {})
    expect(r.data.text).toBe('(empty)')
    expect(r.data.noMatch).toBeUndefined()
  })

  it('the links format keeps its own answer', async () => {
    const r = await realRead('', { selector: '.nav', format: 'links' })
    expect(r.data.noMatch).toBeUndefined()
    expect(r.data.text).toBe('(empty)')
  })
})

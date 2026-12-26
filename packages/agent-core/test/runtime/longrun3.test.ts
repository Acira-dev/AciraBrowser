// SPDX-License-Identifier: AGPL-3.0-only
// LONGRUN3: long-crawl-50 (recording long3). Two real causes, proven from the recording:
//  1. the wrap-up answer the engine asks for at a limit was written (17 of 50 pages, the three counts of those pages) and then HIDDEN by the panel as a "preamble": core now says it in the limit notice (`answered`).
//  2. 12-20 reads per page: a `read` with a selector returned only the FIRST match, so one fact per book cost one read per book. A selector now reads every match.
import { afterEach, describe, expect, it } from 'vitest'
import { buildContentMarkdownExpression, MULTI_MATCH_SRC } from '../../src/cdp/content-markdown'
import { createScriptedModel } from '../../src/providers/mock-model'
import { expressionFor } from '../../src/tools/observe'
import { type Harness, makeHarness } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})
const mk = (model: unknown, over: Record<string, unknown> = {}) => {
  const h = makeHarness({ model: model as never, overrides: { settings: { resumeDelayMs: 5, ...over } } as never })
  hs.push(h)
  return h
}
const track = (args: unknown) => ({ toolCalls: [{ name: 'track', args }] })
const note = (text: string) => ({ toolCalls: [{ name: 'note', args: { text } }] })
const budgetNotices = (h: Harness, runId: string) => h.events.filter((e: any) => e.type === 'notice' && e.tpl === 'notice.budget' && e.runId === runId) as any[]

describe('1. the answer written at a limit is marked, so the person sees it', () => {
  it('the wrap-up step at the tool-call cap ends on words: ONE budget notice, marked `answered`, with the done / total of the list', async () => {
    const script: unknown[] = [track({ items: ['A', 'B', 'C'] }), ...Array.from({ length: 8 }, (_, i) => note(`n${i + 1}`)), { text: '17 pages are done: 88 one-star books. 33 pages are left.' }]
    const h = mk(createScriptedModel(script as never).model, { limits: { maxToolCalls: 10 } })
    const { runId } = await h.rt.send({ chatId: 'chat-l3a', text: 'Do A, B and C.' })
    await h.rt.idle()
    const notices = budgetNotices(h, runId)
    expect(notices).toHaveLength(1)
    expect(notices[0].values).toMatchObject({ limit: 'max_tool_calls', done: 0, total: 3, answered: true })
  })

  it('a step limit ends the same way: the wrap-up answer is marked', async () => {
    const script: unknown[] = [track({ items: ['A', 'B'] }), ...Array.from({ length: 8 }, (_, i) => note(`n${i + 1}`)), { text: 'Here is what I have: nothing is finished.' }]
    const h = mk(createScriptedModel(script as never).model, { limits: { maxSteps: 10 } })
    const { runId } = await h.rt.send({ chatId: 'chat-l3c', text: 'Do A and B.' })
    await h.rt.idle()
    const n = budgetNotices(h, runId)
    expect(n.length).toBeGreaterThanOrEqual(1)
    expect(n.some((x) => x.values.limit === 'max_steps' && x.values.answered === true)).toBe(true)
  })
})

/** A tiny page: elements with children; `contains` is the real DOM meaning (self excluded by the caller). */
type El = { id: string; kids: El[]; contains: (o: El) => boolean }
const el = (id: string, kids: El[] = []): El => {
  const self: El = { id, kids, contains: (o) => o === self || kids.some((k) => k.contains(o)) }
  return self
}
const run = (selection: El[] | Error, o: Record<string, unknown>, walker: (o: any) => string) => {
  const doc = { querySelectorAll: () => { if (selection instanceof Error) throw selection; return selection } }
  const fn = new Function('document', `return (${MULTI_MATCH_SRC})`)(doc) as (f: (o: any) => string, o: unknown) => string
  return fn(walker, o)
}
const walk = (o: any): string => (o.rootEl ? `T:${o.rootEl.id}` : 'FIRST')

describe('2. read with a selector reads EVERY match (one read per page instead of one per book)', () => {
  it('3 matches: the count, then each in page order', () => {
    expect(run([el('b1'), el('b2'), el('b3')], { selector: 'article' }, walk)).toBe('[3 elements match the selector]\n\nT:b1\n\n---\n\nT:b2\n\n---\n\nT:b3')
  })
  it('a match inside another match is not read twice (the outermost ones)', () => {
    const inner = el('inner')
    const outer = el('outer', [inner])
    const other = el('other')
    expect(run([outer, inner, other], { selector: 'div' }, walk)).toBe('[2 elements match the selector]\n\nT:outer\n\n---\n\nT:other')
  })
  it('one match, none, no selector, an invalid selector: exactly the old single read', () => {
    expect(run([el('one')], { selector: 'x' }, walk)).toBe('FIRST')
    expect(run([], { selector: 'x' }, walk)).toBe('FIRST')
    expect(run([el('a'), el('b')], {}, walk)).toBe('FIRST')
    expect(run(new Error('bad selector'), { selector: '!!' }, walk)).toBe('FIRST')
  })
  it('at most 200 matches are read, and it says so', () => {
    const many = Array.from({ length: 250 }, (_, i) => el(`e${i}`))
    const out = run(many, { selector: 'li' }, walk)
    expect(out.startsWith('[250 elements match the selector; the first 200 are shown]')).toBe(true)
    expect(out.split('\n\n---\n\n')).toHaveLength(200)
  })
  it('an empty match (a match with no text) is left out of the list but still counted', () => {
    expect(run([el('a'), el('b'), el('c')], { selector: 'li' }, (o) => (o.rootEl.id === 'b' ? '' : `T:${o.rootEl.id}`))).toBe('[3 elements match the selector]\n\nT:a\n\n---\n\nT:c')
  })
  it('the page script of a markdown read carries it (and the walker takes the element it is given)', () => {
    const src = buildContentMarkdownExpression({ selector: 'article.product_pod' })
    expect(src).toContain(MULTI_MATCH_SRC)
    expect(src).toContain('o.rootEl ||')
    expect(() => new Function(`return ${src}`)).not.toThrow()
  })
  it('text and links reads take every match too: the expressions compile and the links one runs on a small page', () => {
    for (const format of ['text', 'links'] as const) {
      const src = expressionFor(format, { selector: 'article', format } as never)
      expect(() => new Function(`return ${src}`)).not.toThrow()
      expect(src).toContain('querySelectorAll("article")')
    }
    const a = (t: string, href: string) => ({ textContent: t, href })
    const card = (links: unknown[]) => ({ contains: () => false, querySelectorAll: () => links })
    const doc = { querySelectorAll: () => [card([a('One', 'https://x/1')]), card([a('Two', 'https://x/2')])] }
    const out = new Function('document', `return ${expressionFor('links', { selector: 'article', format: 'links' } as never)}`)(doc)
    expect(out).toBe('[One](https://x/1)\n[Two](https://x/2)')
  })
})

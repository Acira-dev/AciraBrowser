// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB6: a helper row's line (ap-sub__line) is plain text: the label of a link, never its address, never a live link; no bold, code or list marks (real app, live35: raw "[Books to Scrape homepage](https://…)").
import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { resetSubagentFoldsForTests, SubagentsBlock } from './SubagentsBlock'
import { plainLine, stripMarkdownInline } from './subagents'

describe('a helper line is plain text', () => {
  it('a link keeps its label only', () => {
    expect(plainLine('The first book on the [Books to Scrape homepage](https://books.toscrape.com/) is "A Light in the Attic".')).toBe('The first book on the Books to Scrape homepage is "A Light in the Attic".')
    expect(plainLine('See [the docs][1] and ![a chart](https://x.example/c.png)')).toBe('See the docs and a chart')
  })
  it('bold, italic, strike and code lose their marks; snake_case and 3 * 4 stay', () => {
    expect(plainLine('**Price:** `51.77` is *cheap* and _fine_ and ~~old~~, in_stock_now, 3 * 4')).toBe('Price: 51.77 is cheap and fine and old, in_stock_now, 3 * 4')
  })
  it('list, heading and quote marks go; items read on one line', () => {
    expect(plainLine('## Result\n- Tipping Point: £10\n- Soumission: £50\n1. third\n> quoted')).toBe('Result Tipping Point: £10 Soumission: £50 third quoted')
  })
  it('never leaves a live link: the text has no anchor syntax and no markup is made from it', () => {
    const t = stripMarkdownInline('[click](javascript:alert(1)) <b>bold</b>')
    expect(t).not.toMatch(/\]\(/)
    expect(t.startsWith('click')).toBe(true)
  })
  it('the real row: a helper that finished with a markdown line shows its words, with no marks and no anchor element', () => {
    setIpcForTests({ invoke: vi.fn(async () => ({ ok: true })) as never })
    setRegistryForTests(buildRegistry({}))
    resetRunsForTests(); resetSubagentFoldsForTests()
    appStore.set(s2 => ({ ...s2, chatId: 'c1', view: 'chat', settings: {} }))
    const e = (seq: number, o: Record<string, unknown>): RunEvent => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 10, ...o }) as RunEvent
    ingestEvents([e(1, { type: 'run.state', state: 'running' }), e(3, { type: 'worker.state', workerId: 'w2', label: 'Helper 2', profile: { profileId: 'p1', label: 'A', name: 'Personal', home: true }, state: 'running', goal: 'Second', site: 'quotes.toscrape.com', startedAt: 1000 }), e(2, { type: 'worker.state', workerId: 'w1', label: 'Helper 1', profile: { profileId: 'p1', label: 'A', name: 'Personal', home: true }, state: 'done', goal: 'First book', site: 'books.toscrape.com', startedAt: 1000, endedAt: 9000, resultLine: 'The first book on the [Books to Scrape homepage](https://books.toscrape.com/) is **A Light in the Attic**.' })])
    const { container } = render(<SubagentsBlock run={runsStore.get().runs.r1!} />)
    const line = container.querySelector('[data-worker="w1"] .ap-sub__line')!
    expect(line.textContent).toBe('The first book on the Books to Scrape homepage is A Light in the Attic.')
    expect(container.querySelector('.ap-sub a')).toBeNull()
  })
})

// DSNB7: the runtime cuts the helper's line to a length before the panel gets it, so the tail can be an unfinished mark (real app, live36: "[MegaChef 10 inch...](https://...").
describe('a helper line cut in the middle of a mark', () => {
  it('the real text from live36', () => {
    expect(plainLine('[MegaChef 10 inch...](https://...')).toBe('MegaChef 10 inch...')
    expect(plainLine('The best match is [MegaChef 10 inch Professional Chef Knife](https://www.shop.example/p/megachef-10-inch-knife?ref=a_b_c&q=1')).toBe('The best match is MegaChef 10 inch Professional Chef Knife')
    expect(plainLine('Cheapest: [MegaChef 10 inch...](https://www.shop.example/p/mega…')).toBe('Cheapest: MegaChef 10 inch...')
  })
  it('an address cut short, a "(" cut off, a label that never closed', () => {
    expect(plainLine('See [the docs](http')).toBe('See the docs')
    expect(plainLine('See [the docs](')).toBe('See the docs')
    expect(plainLine('See [the docs]')).toBe('See the docs')
    expect(plainLine('See [the docs')).toBe('See the docs')
    expect(plainLine('A [first](https://a.example/x) and a [second](https://b.exam')).toBe('A first and a second')
    expect(plainLine('Chart ![a chart](https://x.example/c.p')).toBe('Chart a chart')
  })
  it('a bold, strike or code mark that never closed loses the mark and keeps the words', () => {
    expect(plainLine('**Price is 51.77')).toBe('Price is 51.77')
    expect(plainLine('**x** and **y')).toBe('x and y')
    expect(plainLine('Run `npm install')).toBe('Run npm install')
    expect(plainLine('~~old price')).toBe('old price')
  })
  it('what is not a mark stays: a citation like [1] in the middle, snake_case, a lone star', () => {
    expect(plainLine('Found it [1] in stock_now at 3 * 4')).toBe('Found it [1] in stock_now at 3 * 4')
  })
  it('the real row draws the cut line as plain words (no bracket, no address, no anchor)', () => {
    setIpcForTests({ invoke: vi.fn(async () => ({ ok: true })) as never })
    setRegistryForTests(buildRegistry({}))
    resetRunsForTests(); resetSubagentFoldsForTests()
    appStore.set(s2 => ({ ...s2, chatId: 'c1', view: 'chat', settings: {} }))
    const home = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
    const e = (seq: number, o: Record<string, unknown>): RunEvent => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 10, ...o }) as RunEvent
    ingestEvents([e(1, { type: 'run.state', state: 'running' }), e(3, { type: 'worker.state', workerId: 'w2', label: 'Helper 2', profile: home, state: 'running', goal: 'Second', site: 'b.test', startedAt: 1000 }),
      e(2, { type: 'worker.state', workerId: 'w1', label: 'Helper 1', profile: home, state: 'done', goal: 'Knife', site: 'shop.test', startedAt: 1000, endedAt: 9000, resultLine: 'Top pick: [MegaChef 10 inch Chef Knife](https://www.shop.example/p/mega…' })])
    const { container } = render(<SubagentsBlock run={runsStore.get().runs.r1!} />)
    const line = container.querySelector('[data-worker="w1"] .ap-sub__line')!
    expect(line.textContent).toBe('Top pick: MegaChef 10 inch Chef Knife')
    expect(container.querySelector('.ap-sub a')).toBeNull()
  })
})

// SPDX-License-Identifier: AGPL-3.0-only
// SHOP6: when the only thing a task read was the page of a site's check or refusal, the line under the answer does not say "Based on 1 page it read: <that site>": nothing was learned from it.
// Real content read before the refusal, a page of another site, and anything read after the person's own Hand back still count.
import { describe, expect, it } from 'vitest'
import type { RunEvent, StepEvent } from '../../src/contracts'
import { evidenceOf, refusalPageKeys } from '../../src/runtime/evidence'

const P = { profileId: 'p', name: 'P' }
const step = (over: Partial<StepEvent>): RunEvent => ({ type: 'step', step: { workerId: 'root', tool: 'x', kind: 'snapshot', tabId: 't1', delivery: 'done', profile: P, summary: '', ...over } as StepEvent }) as RunEvent
const open = (dest: string, destPath = '/'): RunEvent => step({ kind: 'tab_open', tool: 'tabs', dest, destPath })
const read = (origin: string, path = '/'): RunEvent => step({ kind: 'snapshot', origin, path })
const refusing = (site: string, why = 'check', extra: Record<string, unknown> = {}): RunEvent => ({ type: 'notice', level: 'warn', tpl: 'notice.site_refusing', values: { site, why, ...extra } }) as unknown as RunEvent
const handedBack: RunEvent = { type: 'takeover', tabId: 't1', profile: P, state: 'handed_back', reason: 'captcha' } as unknown as RunEvent
const ids = (events: RunEvent[]) => evidenceOf(events).says.map((s) => s.id)

describe('SHOP6: nothing was learned from a wall', () => {
  it('the only page read is the check page: no "Based on 1 page" line (the pages stay in the record)', () => {
    const events = [open('https://www.shop.test', '/ip/1'), read('https://www.shop.test', '/ip/1'), refusing('shop.test')]
    const ev = evidenceOf(events)
    expect(ev.says.map((s) => s.id)).not.toContain('say.evidence.pages_1')
    expect(ev.says.map((s) => s.id)).not.toContain('say.evidence.pages_n')
    expect(ev.pages).toHaveLength(1) // the record is not changed: the run did open it
  })
  it('the same when the refusal notice comes before the step that read the wall (the wall is read after it, before any Hand back)', () => {
    expect(ids([open('https://shop.test', '/ip/1'), refusing('shop.test', 'status'), read('https://shop.test', '/blocked?x=1')])).not.toContain('say.evidence.pages_n')
    expect(ids([open('https://shop.test', '/ip/1'), refusing('shop.test'), read('https://shop.test', '/blocked')])).not.toContain('say.evidence.pages_1')
  })
  it('a page of that site read BEFORE the refusal is real content: the line stays', () => {
    const events = [read('https://shop.test', '/'), open('https://shop.test', '/ip/1'), read('https://shop.test', '/ip/1'), refusing('shop.test')]
    expect(ids(events)).toContain('say.evidence.pages_n')
  })
  it('a page of another site stays: the line stays', () => {
    expect(ids([read('https://other.test', '/a'), open('https://shop.test', '/ip/1'), read('https://shop.test', '/ip/1'), refusing('shop.test')])).toContain('say.evidence.pages_n')
  })
  it('after the person\'s own Hand back the page is read for real: the line stays', () => {
    expect(ids([open('https://shop.test', '/ip/1'), refusing('shop.test'), handedBack, read('https://shop.test', '/ip/1')])).toContain('say.evidence.pages_1')
    expect(ids([open('https://shop.test', '/ip/1'), refusing('shop.test'), handedBack, read('https://shop.test', '/cart')])).toContain('say.evidence.pages_1') // SHOP1: the page that was refused was opened, never read; the cart was
  })
  it('a site the person themselves refused (the page was not allowed) is not a wall: the line stays; a run without any refusal is untouched', () => {
    expect(ids([read('https://shop.test', '/a'), refusing('shop.test', 'hop_denied')])).toContain('say.evidence.pages_1')
    expect(ids([read('https://shop.test', '/a')])).toContain('say.evidence.pages_1')
  })
  it('a sub-domain of the refused site is that site (www / m); an unrelated host that merely ends the same is not', () => {
    expect(refusalPageKeys([read('https://m.shop.test', '/x'), refusing('shop.test')]).size).toBe(1)
    expect(refusalPageKeys([read('https://notshop.test', '/x'), refusing('shop.test')]).size).toBe(0)
  })
})

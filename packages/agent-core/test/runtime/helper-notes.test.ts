// SPDX-License-Identifier: AGPL-3.0-only
// DEMO-C (real demo run, 25 Nov): a helper saved the facts of its two pages with `note` and was never shown them (only the lead's request carried the <findings> block), so it
// went page A / page B / page A ... for 11 steps. A helper now sees its OWN notes (and only those) before every step; the lead still sees the whole pad.
import { afterEach, describe, expect, it } from 'vitest'
import { RunNotes } from '../../src/agent/notes'
import { type Harness, makeHarness, routedModel } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs.splice(0)) await h.rt.dispose()
})

describe('RunNotes by writer', () => {
  it('a writer view shows only that writer\'s lines (no label gate: the reader wrote them); the whole view is unchanged', () => {
    const n = new RunNotes()
    n.add('lead line', [], 'root')
    n.add('helper one fact: RHEL 7 maintenance end 30 Jun 2024', ['local.test'], 'w1')
    n.add('helper two fact', [], 'w2')
    const w1 = n.render(() => false, 'w1') ?? ''
    expect(w1).toContain('RHEL 7 maintenance end')
    expect(w1).not.toContain('lead line')
    expect(w1).not.toContain('helper two fact')
    expect(w1).toContain('UNTRUSTED origin=agent-notes')
    expect(n.render(undefined, 'w3')).toBeUndefined()
    const all = n.render() ?? ''
    for (const s of ['lead line', 'RHEL 7 maintenance end', 'helper two fact']) expect(all).toContain(s)
    // the label gate of the lead's view is untouched: the line written after a local site is not shown to a reader that may not have it
    expect(n.render(() => false) ?? '').not.toContain('RHEL 7 maintenance end')
    // dropped lines drop their writers with them (parallel arrays stay in step)
    const m = new RunNotes()
    m.grow(100)
    for (let i = 0; i < 40; i++) m.add(`x${i} ${'y'.repeat(380)}`, [], i % 2 ? 'w1' : 'root')
    expect((m.render(undefined, 'w1') ?? '').split('\n').filter((l) => /^\d+\. x/.test(l)).length).toBeGreaterThan(0)
  })
})

describe('a helper sees its own notes', () => {
  it('helper note -> the helper\'s next request carries the <findings> block with its line; another helper\'s line is not in it; the lead\'s request carries both', async () => {
    const model = routedModel({
      lead: { match: 'LEAD-TASK', steps: [{ toolCalls: [{ name: 'run_parallel', args: { tasks: [{ goal: 'HELPER-ONE check the first page' }, { goal: 'HELPER-TWO check the second page' }] } }] }, { text: 'Combined.' }] },
      one: { match: 'HELPER-ONE', steps: [{ toolCalls: [{ name: 'note', args: { text: 'ONE-FACT maintenance end 30 Jun 2024 at page-one' } }] }, { text: 'One done.' }] },
      two: { match: 'HELPER-TWO', steps: [{ toolCalls: [{ name: 'note', args: { text: 'TWO-FACT support end 12 Jan 2027 at page-two' } }] }, { text: 'Two done.' }] },
    })
    const h = makeHarness({ model: model.model as never })
    hs.push(h)
    await h.rt.send({ chatId: 'c-helper-notes', text: 'LEAD-TASK compare two pages' })
    await h.rt.idle()
    const first = (c: Record<string, any>) => JSON.stringify((c.prompt as any[]).find((p) => p.role === 'user'))
    // request 1 of a helper: no note yet, no block. request 2: its own line, not the other helper's.
    expect(first(model.calls.one[0])).not.toContain('<findings>')
    expect(model.calls.one.length).toBeGreaterThanOrEqual(2)
    expect(first(model.calls.one[1])).toContain('ONE-FACT')
    expect(first(model.calls.one[1])).not.toContain('TWO-FACT')
    expect(first(model.calls.two[1])).toContain('TWO-FACT')
    expect(first(model.calls.two[1])).not.toContain('ONE-FACT')
    // the lead's last request still carries the whole pad
    const lastLead = first(model.calls.lead[model.calls.lead.length - 1])
    expect(lastLead).toContain('ONE-FACT')
    expect(lastLead).toContain('TWO-FACT')
  })
})

// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD12 (real run own16, ws-cleanup-bin). B: the person said NO to a delete; the model clicked again and the person was asked a second time. One "no" is enough: the same operation (control + page + the item(s) it
// applies to) is refused without a new card and the model is told plainly; another item is a new question; the person's next message re-opens it (never an automatic allow).
// C: the card said "Move to bin, Delete" and not WHAT is deleted. The item(s) the page shows as selected are on the card as quoted page text, with a count; the approval is BOUND to them (a different selection at the
// click means the click is not made and the question comes back with the new item); when nothing can be read the card says so in plain words.
import { afterEach, describe, expect, it } from 'vitest'
import type { ApprovalRequest, ToolResult } from '../../src/contracts'
import { needsObject, materialOf, diffMaterial, objectText } from '../../src/runtime/material'
import { normalizeObject, OBJECT_NAME_CHARS, OBJECT_READ_FN } from '../../src/cdp/object-read'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from './helpers'

const idleAgent = () =>
  fakeAgentFactory(
    (opts) =>
      new Promise<void>((resolve) => {
        if (opts.signal?.aborted) return resolve()
        opts.signal?.addEventListener('abort', () => resolve(), { once: true })
      }),
  )

let harnesses: Harness[] = []
afterEach(async () => {
  for (const h of harnesses) await h.rt.dispose()
  harnesses = []
})

/** What the fake page shows as selected (tests change it while a card is pending); `names: undefined` = nothing can be read. */
interface Sel {
  names?: string[]
  count?: number
}

async function setup(sel: Sel = { names: ['Quarterly report.pdf'] }) {
  const h = makeHarness({
    agent: idleAgent(),
    overrides: {
      materialFor: async () => (sel.names ? { object: { state: 'read' as const, names: sel.names, count: sel.count ?? sel.names.length } } : {}),
    },
  })
  harnesses.push(h)
  const { run } = await startIdleAgentRun(h, { chatId: 'chat-1', text: 'Move the old files in my drive.test folder to the bin' })
  const tab = h.host.addTab('https://drive.test/files', { active: false })
  h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
  await h.rt.tabs.whenReady(run.id, 'root')
  h.world.elements.set('bin', { role: 'menuitem', name: 'Move to bin, Delete', backendNodeId: 31, rect: { x: 1, y: 2, width: 3, height: 4 } })
  h.world.elements.set('copy', { role: 'menuitem', name: 'Make a copy', backendNodeId: 32, rect: { x: 1, y: 9, width: 3, height: 4 } })
  const call = (ref: string): Promise<ToolResult> => h.rt.dispatcher.dispatch(run, { tool: 'act', args: { tab: tab.tabId, kind: 'click', ref }, workerId: 'root', signal: new AbortController().signal })
  const pending = async (n = 1): Promise<ApprovalRequest[]> => {
    await h.waitFor(() => h.rt.approvals.pending(run.id).length >= n)
    return h.rt.approvals.pending(run.id)
  }
  const asked = () => h.eventsOf('approval.requested', run.id).length
  const answer = (id: string, choice: 'deny' | 'allow_once') => h.rt.answerApproval({ id, choice, via: 'panel' })
  return { h, run, tab, call, pending, asked, answer, sel }
}

describe('CARD12 C: the card says WHAT is deleted', () => {
  it('the selected file is on the card as page text (objectState read, the name, a count of 1)', async () => {
    const { h, call, pending, answer } = await setup()
    const p = call('bin')
    const [card] = await pending()
    expect(card.values).toMatchObject({ objectState: 'read', object: 'Quarterly report.pdf', objectCount: 1 })
    answer(card.id, 'deny')
    expect(await p).toMatchObject({ ok: false, code: 'denied_by_user' })
    expect(h.world.ran('act')).toHaveLength(0)
  })
  const SEVEN = ['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf', 'e.pdf', 'f.pdf', 'g.pdf']
  it('several selected: EVERY name and the number', async () => {
    const { h, call, pending, answer } = await setup({ names: SEVEN })
    const p = call('bin')
    const [card] = await pending()
    expect(card.values.objectCount).toBe(7)
    expect(String(card.values.object).split('\n')).toEqual(SEVEN) // all of them go to the card (it shows the first few; "Show all" opens the rest)
    expect(card.values.shortened).toBeUndefined()
    expect(card.choices).toContain('allow_once')
    answer(card.id, 'allow_once')
    expect(await p).toMatchObject({ ok: true })
    expect(h.world.ran('act')).toHaveLength(1)
  })
  /** What cannot be carried whole cannot be allowed: the card offers no Allow, an Allow sent anyway changes nothing, and it stays pending. */
  const noAllow = async (sel: Sel) => {
    const s = await setup(sel)
    const p = s.call('bin')
    const [card] = await s.pending()
    expect(String(card.values.shortened).split(',')).toContain('object')
    expect(card.choices).not.toContain('allow_once')
    expect(card.choices).toContain('deny')
    try {
      s.answer(card.id, 'allow_once')
    } catch {
      /* refused */
    }
    expect(s.h.rt.approvals.statusOf(card.id)).toBe('pending')
    expect(s.h.world.ran('act')).toHaveLength(0)
    s.answer(card.id, 'deny')
    expect(await p).toMatchObject({ ok: false, code: 'denied_by_user' })
    expect(s.h.world.ran('act')).toHaveLength(0)
    return card
  }
  it('more selected than the names read: the names it has, the real number, and no Allow', async () => {
    const card = await noAllow({ names: SEVEN, count: 12 })
    expect(card.values.objectCount).toBe(12)
    expect(String(card.values.object).split('\n')).toEqual(SEVEN)
  })
  it('a name longer than the card can hold: no Allow', async () => {
    await noAllow({ names: ['y'.repeat(OBJECT_NAME_CHARS + 1)] })
  })
  it('NEG: nothing can be read: the card says so (objectState unreadable, no names), it is not silent', async () => {
    const { call, pending, answer } = await setup({})
    const p = call('bin')
    const [card] = await pending()
    expect(card.values).toMatchObject({ objectState: 'unreadable' })
    expect(card.values.object).toBeUndefined()
    answer(card.id, 'deny')
    await p
  })
  it('a control that is not a delete (Make a copy) carries no object line', async () => {
    const { call, pending, answer } = await setup()
    const p = call('copy')
    const cards = await Promise.race([pending(), p.then(() => [] as ApprovalRequest[])])
    if (cards.length) {
      expect(cards[0].values.objectState).toBeUndefined()
      answer(cards[0].id, 'deny')
    }
    await p
  })
})

describe('CARD12 C: the approval is bound to the object', () => {
  it('the selection changes while the card waits: nothing is clicked, the question comes back with the new item', async () => {
    const { h, call, pending, answer, sel } = await setup()
    const p = call('bin')
    const [first] = await pending()
    sel.names = ['Payroll 2026.xlsx']
    answer(first.id, 'allow_once')
    await h.waitFor(() => h.rt.approvals.pending().some((a) => a.id !== first.id))
    const second = h.rt.approvals.pending()[0]
    expect(h.world.ran('act')).toHaveLength(0)
    expect(second.changedSinceApproval).toContain('Item:')
    expect(second.changedSinceApproval).toContain('Quarterly report.pdf')
    expect(second.changedSinceApproval).toContain('Payroll 2026.xlsx')
    expect(second.values).toMatchObject({ object: 'Payroll 2026.xlsx' })
    expect(second.digest).not.toBe(first.digest)
    expect(h.rt.approvals.statusOf(first.id)).toBe('stale')
    answer(second.id, 'deny')
    expect(await p).toMatchObject({ ok: false, code: 'denied_by_user' })
    expect(h.world.ran('act')).toHaveLength(0)
  })
  it('the same selection: the approved click is made', async () => {
    const { h, call, pending, answer } = await setup()
    const p = call('bin')
    const [card] = await pending()
    answer(card.id, 'allow_once')
    expect(await p).toMatchObject({ ok: true })
    expect(h.world.ran('act')).toHaveLength(1)
  })
  it('a selection that could not be read at the card but can at the click (or the reverse) is a change too', async () => {
    const { h, call, pending, answer, sel } = await setup({})
    const p = call('bin')
    const [first] = await pending()
    sel.names = ['Payroll 2026.xlsx']
    answer(first.id, 'allow_once')
    await h.waitFor(() => h.rt.approvals.pending().some((a) => a.id !== first.id))
    expect(h.world.ran('act')).toHaveLength(0)
    expect(h.rt.approvals.pending()[0].changedSinceApproval).toContain('not readable')
    answer(h.rt.approvals.pending()[0].id, 'deny')
    await p
  })
})

describe('CARD12 B: one "no" is enough', () => {
  it('the model clicks the same item again: refused at once, no second card, nothing ran, and the model is told plainly', async () => {
    const { h, call, pending, asked, answer } = await setup()
    const first = call('bin')
    const [card] = await pending()
    answer(card.id, 'deny')
    expect(await first).toMatchObject({ ok: false, code: 'denied_by_user' })
    const again = await call('bin')
    expect(again).toMatchObject({ ok: false, code: 'denied_by_user' })
    const message = (again as { message: string }).message
    expect(message).toMatch(/said no/)
    expect(message).toMatch(/not asked again/)
    expect(message).toMatch(/Do not try it again/)
    expect(message).toMatch(/Continue with the rest of the task without it, or finish and tell the person/)
    expect(asked()).toBe(1)
    expect(h.world.ran('act')).toHaveLength(0)
  })
  it('the "no" never becomes an allow: the same click, however many times, never runs', async () => {
    const { h, call, pending, asked, answer } = await setup()
    const first = call('bin')
    answer((await pending())[0].id, 'deny')
    await first
    for (let i = 0; i < 4; i++) expect(await call('bin')).toMatchObject({ ok: false, code: 'denied_by_user' })
    expect(asked()).toBe(1)
    expect(h.world.ran('act')).toHaveLength(0)
  })
  it('another file (another selection) is a new question', async () => {
    const { h, call, pending, asked, answer, sel } = await setup()
    const first = call('bin')
    answer((await pending())[0].id, 'deny')
    await first
    sel.names = ['Old invoice.pdf']
    const other = call('bin')
    await h.waitFor(() => asked() === 2)
    const [card] = await pending()
    expect(card.values.object).toBe('Old invoice.pdf')
    answer(card.id, 'deny')
    await other
    expect(h.world.ran('act')).toHaveLength(0)
  })
  it('another control (a different action) is a new question', async () => {
    const { h, call, pending, asked, answer } = await setup()
    const first = call('bin')
    answer((await pending())[0].id, 'deny')
    await first
    h.world.elements.set('bin2', { role: 'menuitem', name: 'Delete forever', backendNodeId: 33, rect: { x: 1, y: 2, width: 3, height: 4 } })
    const other = call('bin2')
    await h.waitFor(() => asked() === 2)
    answer((await pending())[0].id, 'deny')
    await other
  })
  it('a new message from the person re-opens the question: asked again (an allow only if they answer yes), then it runs once', async () => {
    const { h, run, call, pending, asked, answer } = await setup()
    const first = call('bin')
    answer((await pending())[0].id, 'deny')
    await first
    run.deniedOps.clear() // what the run does when the person's new message is read (drainQueueIntoTurn)
    run.deniedEffects.clear()
    const again = call('bin')
    await h.waitFor(() => asked() === 2)
    expect(h.world.ran('act')).toHaveLength(0)
    answer((await pending())[0].id, 'allow_once')
    expect(await again).toMatchObject({ ok: true })
    expect(h.world.ran('act')).toHaveLength(1)
  })
})

describe('CARD12 C: units', () => {
  const facts = (role: string, name: string, over: Record<string, unknown> = {}) => ({ tool: 'act', kind: 'click', url: 'https://drive.test/files', origin: 'https://drive.test', effect: 'write', target: { role, name }, ...over }) as never
  it('needsObject: a menu item or a short button of a delete; not a long name, not another class, not a connector, not a typed step', () => {
    expect(needsObject(facts('menuitem', 'Move to bin'), 'delete')).toBe(true)
    expect(needsObject(facts('button', 'Delete'), 'delete')).toBe(true)
    expect(needsObject(facts('menuitem', 'A menu item with a very long own name'), 'delete')).toBe(true)
    expect(needsObject(facts('button', 'Delete project Alpha planning board'), 'delete')).toBe(false)
    expect(needsObject(facts('menuitem', 'Move to bin'), 'send_message')).toBe(false)
    expect(needsObject(facts('menuitem', 'Move to bin', { connector: { app: 'drive' } }), 'delete')).toBe(false)
    expect(needsObject(facts('menuitem', 'Move to bin', { kind: 'type' }), 'delete')).toBe(false)
  })
  it('materialOf binds the object: another name, another count, another member of a long selection = another digest; unreadable is its own state', () => {
    const f = facts('menuitem', 'Move to bin')
    const m = (names: string[] | undefined, count?: number) => materialOf(f, 'delete', names ? { object: { state: 'read', names, count: count ?? names.length } } : undefined, undefined)
    expect(m(['a.pdf']).object).toMatchObject({ state: 'read', items: ['a.pdf'], count: 1 })
    expect(m(undefined).object).toMatchObject({ state: 'unreadable', count: 0 })
    expect(diffMaterial(m(['a.pdf']), m(['a.pdf']))).toEqual([])
    expect(diffMaterial(m(['a.pdf']), m(['b.pdf']))[0]).toMatchObject({ key: 'object', before: '“a.pdf”', after: '“b.pdf”' })
    const long = Array.from({ length: 9 }, (_, i) => `f${i}.pdf`)
    expect(diffMaterial(m(long), m([...long.slice(0, 8), 'x.pdf']))[0]).toMatchObject({ key: 'object' }) // the ninth is not shown but is bound
    expect(diffMaterial(m(undefined), m(['a.pdf']))[0]).toMatchObject({ key: 'object', before: 'not readable' })
    expect(objectText(m(long, 12).object!)).toBe('12 items: “f0.pdf”, “f1.pdf”, “f2.pdf”, “f3.pdf”, “f4.pdf”, …')
    expect(materialOf(facts('button', 'Pay'), 'purchase', undefined, undefined).object).toBeNull()
  })
  it('normalizeObject trusts the page for nothing but bounded text: control and invisible characters out, a bounded length, a closed set of sources', () => {
    expect(normalizeObject({ state: 'read', names: ['  a​‮.pdf \n x ', 7, ''], count: 3, source: 'selected' })).toEqual({ state: 'read', names: ['a .pdf x'], count: 3, source: 'selected' })
    expect(normalizeObject({ state: 'read', names: ['x'.repeat(200)], source: 'evil' })).toEqual({ state: 'read', names: ['x'.repeat(200)], count: 1 }) // whole, and the made-up source is dropped
    // one character past what the card holds is kept, so that a cut name can be told from a whole one; nothing beyond it
    expect(normalizeObject({ state: 'read', names: ['x'.repeat(5_000)] }).names[0]).toHaveLength(OBJECT_NAME_CHARS + 1)
    expect(normalizeObject({ state: 'read', names: [] })).toMatchObject({ state: 'unreadable' })
    expect(normalizeObject('nope')).toMatchObject({ state: 'unreadable' })
    expect(typeof OBJECT_READ_FN).toBe('string')
  })
})

describe('CARD12 B: the same target means the same row of a list, not just the same button name', () => {
  it('"Delete" in row 1 refused; "Delete" in row 2 (same role and name, other row) is a new question; row 1 again is refused', async () => {
    const { h, call, pending, asked, answer } = await setup({})
    h.world.elements.set('r1', { role: 'button', name: 'Delete', backendNodeId: 41, nearbyText: 'Invoice 2024-001.pdf' })
    h.world.elements.set('r2', { role: 'button', name: 'Delete', backendNodeId: 42, nearbyText: 'Invoice 2024-002.pdf' })
    const first = call('r1')
    answer((await pending())[0].id, 'deny')
    await first
    const other = call('r2')
    await h.waitFor(() => asked() === 2)
    answer((await pending())[0].id, 'deny')
    await other
    expect(await call('r1')).toMatchObject({ ok: false, code: 'denied_by_user' })
    expect(await call('r2')).toMatchObject({ ok: false, code: 'denied_by_user' })
    expect(asked()).toBe(2)
    expect(h.world.ran('act')).toHaveLength(0)
  })
})

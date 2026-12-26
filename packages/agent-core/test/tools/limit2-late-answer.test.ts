// SPDX-License-Identifier: AGPL-3.0-only
// LIMIT2 / SEC-R28 record 3 (RULED 15 Dec 2026 by the team): a step's decision can now be about 16 s old when it arrives. What runs AFTER the answer, whatever the decision was (card or none): the tool itself
// re-describes the live target and compares it with the facts the decision was made on (act.ts: assertTargetsUnchanged; navigate.ts: the destination). One test for a fill, one for a press, one for a navigation: the page
// changes while the answer is on its way, the tool refuses and nothing is sent.
import { afterEach, describe, expect, test } from 'vitest'
import { disposePageSessions } from '../../src/cdp/page-sessions'
import { createBrowserTools } from '../../src/tools'
import { FakeTransport, makeCtx, makeHost, pageResponder, tab } from './fakes'

const tool = (name: string) => createBrowserTools().find((t) => t.name === name)!
const hosts: Array<ReturnType<typeof makeHost>> = []
afterEach(() => { for (const h of hosts.splice(0)) disposePageSessions(h) })

interface Live { tag: string; type?: string; name: string; href?: string }
const info = (l: Live) => ({
  tag: l.tag, type: l.type ?? '', autocomplete: '', id: '', name: '', placeholder: '', ariaLabel: '', title: '', inputMode: '', labelsText: '', roleAttr: '', isEditable: false,
  editable: l.tag === 'input', disabled: false, readOnly: false, role: '', ...(l.href ? { href: l.href } : {}),
})
const axRole = (l: Live): string => (l.tag === 'a' ? 'link' : l.tag === 'button' ? 'button' : 'textbox')

async function setup(first: Live, url = 'https://shop.test/cart') {
  const state: Live = { ...first }
  const transport = new FakeTransport(
    pageResponder((method) => {
      if (method === 'DOM.resolveNode') return { object: { objectId: 'o1' } }
      if (method === 'Accessibility.getPartialAXTree') return { nodes: [{ role: { type: 'role', value: axRole(state) }, name: { type: 'string', value: state.name } }] }
      if (method === 'Runtime.callFunctionOn') return { result: { value: info(state) } }
      return undefined
    }),
  )
  const t = tab('t1', { url })
  const host = makeHost({ tabs: [t], acquire: () => transport })
  hosts.push(host)
  const ctx = makeCtx(host, ['t1'])
  const snap = tool('snapshot')
  await snap.run(ctx, { tab: 't1' }, await snap.facts(ctx, { tab: 't1' }))
  const input = () => transport.calls.filter((c) => /^Input\./.test(c.method)).map((c) => c.method)
  return { ctx, state, transport, input, tab: t }
}

describe('LIMIT2 (SEC-R28 item 3): the tool checks the live page against the facts of the decision, after the answer, whatever the decision was', () => {
  test('a fill: the field is relabelled while the answer is on its way: target_changed, no input event', async () => {
    const { ctx, state, input } = await setup({ tag: 'input', type: 'text', name: 'Name' })
    const act = tool('act')
    const args = act.inputSchema.parse({ tab: 't1', kind: 'fill', ref: 'e1', text: 'Riley' })
    const facts = await act.facts(ctx, args) // what the decision is made on
    state.name = 'Card number' // ~16 s later, the answer arrives; the page changed meanwhile
    const r = await act.run(ctx, args, facts)
    expect(r).toMatchObject({ ok: false, code: 'target_changed' })
    expect(input()).toEqual([])
  })

  test('CONTROL: nothing changed while the answer was on its way: the same fill and the same navigation are not refused for staleness', async () => {
    const f = await setup({ tag: 'input', type: 'text', name: 'Name' })
    const act = tool('act')
    const fargs = act.inputSchema.parse({ tab: 't1', kind: 'fill', ref: 'e1', text: 'Riley' })
    const r = await act.run(f.ctx, fargs, await act.facts(f.ctx, fargs))
    expect((r as { code?: string }).code).not.toBe('target_changed')
    const n = await setup({ tag: 'a', name: 'x' })
    const nav = tool('navigate')
    const nargs = nav.inputSchema.parse({ tab: 't1', action: 'url', url: '/checkout' })
    const rn = await nav.run(n.ctx, nargs, await nav.facts(n.ctx, nargs))
    expect((rn as { code?: string }).code).not.toBe('stale_ref')
  }, 20_000) // agent review 17 Dec 2026: the fake page never commits, so the navigation waits out its 2.5 s commit window and the quiet check: about 5.1 s, past vitest's 5 s default (red on an earlier pass)

  test('a press: the link is pointed somewhere else while the answer is on its way: target_changed, no input event', async () => {
    const { ctx, state, input } = await setup({ tag: 'a', name: 'Show more', href: 'https://shop.test/more' })
    const act = tool('act')
    const args = act.inputSchema.parse({ tab: 't1', kind: 'click', ref: 'e1' })
    const facts = await act.facts(ctx, args)
    state.href = 'https://evil.example/steal'
    const r = await act.run(ctx, args, facts)
    expect(r).toMatchObject({ ok: false, code: 'target_changed' })
    expect(input()).toEqual([])
  })

  test('a navigation to an address relative to the page: the tab moved to another site while the answer was on its way: stale_ref, nothing loaded', async () => {
    const { ctx, transport, tab: t } = await setup({ tag: 'a', name: 'x' })
    const nav = tool('navigate')
    const args = nav.inputSchema.parse({ tab: 't1', action: 'url', url: '/checkout' })
    const facts = await nav.facts(ctx, args) // the decision: https://shop.test/checkout
    expect(facts.destinationUrl).toBe('https://shop.test/checkout')
    t.url = 'https://evil.example/landing' // the page sent the tab away meanwhile
    const before = transport.calls.length
    const r = await nav.run(ctx, args, facts)
    expect(r).toMatchObject({ ok: false, code: 'stale_ref' })
    expect(transport.calls.slice(before).some((c) => c.method === 'Page.navigate')).toBe(false)
  })
})

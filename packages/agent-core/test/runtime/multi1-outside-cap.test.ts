// SPDX-License-Identifier: AGPL-3.0-only
// MULTI1 (RULED 16 Dec 2026, founder: the no-limit ruling is about the person's OWN chats): tasks an outside agent STARTS (principal mcp, acira_run_task) keep the old cap of 3, counted over outside-agent tasks
// only; they never take a slot from the person's chats and the person's chats never block them. A person's own chat on a hosted coding agent is the person's chat (principal agent): 20.
import { afterEach, describe, expect, it } from 'vitest'
import { RuntimeError } from '../../src/runtime/run-manager'
import { makeHarness, scriptedModel, startExternal, type Harness } from './helpers'

let hs: Harness[] = []
afterEach(async () => { for (const h of hs) await h.rt.dispose(); hs = [] })
const mk = () => {
  const { model } = scriptedModel([{ text: 'x', hang: true }])
  const h = makeHarness({ model })
  hs.push(h)
  return h
}
const outside = (h: Harness, i: number) => h.rt.startRun({ principal: { kind: 'mcp', pairingId: `p${i}`, client: 'agent' } as never, prompt: `Read https://shop.test/${i}`, chatId: `outside-${i}`, posture: 'ask_first', lease: { origins: ['https://shop.test'], allowActions: false } } as never)

describe('MULTI1: outside agents keep their own cap of 3', () => {
  it('the 4th outside task is refused with the true number while the person starts chats freely, and the person fills no outside slot', async () => {
    const h = mk()
    for (let i = 0; i < 3; i++) await outside(h, i)
    await expect(outside(h, 3)).rejects.toMatchObject({ code: 'too_many_runs', message: expect.stringContaining('3 tasks started by outside agents') })
    for (let i = 0; i < 8; i++) await h.rt.send({ chatId: `own-${i}`, text: `look at shop.test ${i}` }) // the person's chats are not blocked by the outside tasks
    h.rt.stopAll()
  })
  it('the person\'s chats never block an outside task below 3', async () => {
    const h = mk()
    for (let i = 0; i < 6; i++) await h.rt.send({ chatId: `own-${i}`, text: `look at shop.test ${i}` })
    for (let i = 0; i < 3; i++) await outside(h, i)
    h.rt.stopAll()
  })
  it('simultaneous outside starts give at most 3', async () => {
    const h = mk()
    const res = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => outside(h, i)))
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(3)
    for (const r of res) if (r.status === 'rejected') expect((r.reason as RuntimeError).code).toBe('too_many_runs')
    h.rt.stopAll()
  })
  it('six of the person\'s own chats on a hosted coding agent all start (principal agent, external run, no cap but its own)', async () => {
    const h = mk()
    for (let i = 0; i < 6; i++) await startExternal(h, { principal: { kind: 'agent', chatId: `hosted-${i}`, via: 'codex' } as never, own: true as never, hosted: { chatId: `hosted-${i}` } as never, posture: 'ask_first' } as never)
    h.rt.stopAll()
  })
})

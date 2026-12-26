// SPDX-License-Identifier: AGPL-3.0-only
// R101 plat r2 (founder, 21 Nov night): a message sent while a run works ("Send now") was read by the agent between two steps, but saved as a separate row AFTER the agent's whole turn:
// on reload and in exports the person's bubble came out BENEATH the final answer, out of order. The transcript is ordered by delivery now: what the agent had produced before the message
// was read, the message, then what it produced after.
import { afterEach, describe, expect, it } from 'vitest'
import { makeHarness, scriptedModel, sleep, type Harness } from './helpers'

let hs: Harness[] = []
afterEach(async () => { for (const h of hs) await h.rt.dispose(); hs = [] })
const mk = (model: never) => { const h = makeHarness({ model }); hs.push(h); return h }

const rows = (h: Harness, chatId: string) =>
  h.store.repo<{ id: string; chatId: string; role: string; ord: number; ui: { parts: Array<{ type: string; text?: string }> } }>('messages').list({ chatId }).filter((m) => m.chatId === chatId).sort((a, b) => a.ord - b.ord)
const textOf = (m: { ui: { parts: Array<{ type: string; text?: string }> } }) => m.ui.parts.filter((p) => p.type === 'text').map((p) => p.text).join('')

describe('the transcript is ordered by delivery', () => {
  it('a message read between two steps sits between what the agent produced before and after it', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { model, calls } = scriptedModel([
      { toolCalls: [{ name: 'snapshot', args: {} }], waitFor: gate },
      { text: 'Here is the page, as you asked after I started.' },
    ])
    const h = mk(model as never)
    h.world.pageText.clear()
    const first = await h.rt.send({ chatId: 'chat-ord', text: 'look at the page' })
    await h.waitFor(() => calls.length === 1)
    const second = await h.rt.send({ chatId: 'chat-ord', text: 'also tell me the title' })
    expect(second.queued).toBe(true)
    release()
    await h.rt.idle()
    await sleep(50)
    const seq = rows(h, 'chat-ord').map((m) => `${m.role}:${m.role === 'user' ? textOf(m) : textOf(m).slice(0, 18) || '(steps)'}`)
    expect(seq).toEqual(['user:look at the page', 'assistant:(steps)', 'user:also tell me the title', 'assistant:Here is the page, '])
    // the monotonic order is the stored order, not the run's end
    const ords = rows(h, 'chat-ord').map((m) => m.ord)
    expect(ords).toEqual([...ords].sort((a, b) => a - b))
    expect(new Set(ords).size).toBe(ords.length)
    expect(h.runObj(first.runId).state).toBe('done')
    // the panel hears the delivery with the words and the place in the live message
    const notices = h.eventsOf('notice', first.runId).filter((e) => e.type === 'notice' && e.tpl === 'notice.queue_delivered') as Array<{ values: Record<string, unknown> }>
    expect(notices).toHaveLength(1)
    expect(notices[0]!.values).toMatchObject({ count: 1, text: 'also tell me the title' })
    expect(typeof notices[0]!.values.afterParts).toBe('number')
  })

  it('two queued messages are delivered together, in the order they were typed, before the answer to them', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { model, calls } = scriptedModel([{ toolCalls: [{ name: 'snapshot', args: {} }], waitFor: gate }, { text: 'Both noted.' }])
    const h = mk(model as never)
    h.world.pageText.clear()
    await h.rt.send({ chatId: 'chat-ord2', text: 'look' })
    await h.waitFor(() => calls.length === 1)
    await h.rt.send({ chatId: 'chat-ord2', text: 'first extra' })
    await h.rt.send({ chatId: 'chat-ord2', text: 'second extra' })
    release()
    await h.rt.idle()
    await sleep(50)
    const seq = rows(h, 'chat-ord2').map((m) => `${m.role}:${m.role === 'user' ? textOf(m) : textOf(m).slice(0, 10) || '(steps)'}`)
    expect(seq).toEqual(['user:look', 'assistant:(steps)', 'user:first extra', 'user:second extra', 'assistant:Both noted'])
  })
})

describe('an exact stop phrase typed while a task works is Stop', () => {
  it('"stop please" ends the run through the real Stop (nothing is queued), his bubble is in the transcript before the stopped state, and a longer sentence stays an ordinary queued message', async () => {
    const gate = new Promise<void>(() => undefined) // the first model step never ends by itself
    const { model, calls } = scriptedModel([{ toolCalls: [{ name: 'snapshot', args: {} }], waitFor: gate }])
    const h = mk(model as never)
    h.world.pageText.clear()
    const first = await h.rt.send({ chatId: 'chat-stop', text: 'look at the cart' })
    await h.waitFor(() => calls.length === 1)
    const longer = await h.rt.send({ chatId: 'chat-stop', text: 'stop at the cart page and do not pay' })
    expect(longer.queued).toBe(true) // an ordinary message
    const sent = await h.rt.send({ chatId: 'chat-stop', text: 'Stop please.' })
    expect(sent).toMatchObject({ runId: first.runId, queued: false })
    await h.rt.idle()
    expect(h.runObj(first.runId).state).toBe('stopped')
    expect(h.runObj(first.runId).stopReason).toBe('user')
    expect(rows(h, 'chat-stop').filter((m) => m.role === 'user').map(textOf)).toContain('Stop please.')
    const delivered = h.eventsOf('notice', first.runId).filter((e) => e.type === 'notice' && e.tpl === 'notice.queue_delivered') as Array<{ values: Record<string, unknown> }>
    expect(delivered.map((e) => e.values.text)).toEqual(['Stop please.'])
  })
})

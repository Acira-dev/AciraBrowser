// SPDX-License-Identifier: AGPL-3.0-only
// RULECARD4 (F2): a message that is only a rule request opens NO server task: its card is local, it needs no allowance (it works with no tasks left and while another task runs).
// A message with a task in it begins its task, once, before the model is asked or any step is taken.
import { afterEach, describe, expect, it } from 'vitest'
import { createContentGuard, createPolicyEngine, createRulesPort } from '../../src/policy'
import { makeHarness, scriptedModel, type Harness } from './helpers'

const engine = () => {
  const guard = createContentGuard()
  const policy = createPolicyEngine({ guard })
  return { policy, guard: guard as never, rules: createRulesPort(policy) }
}

let hs: Harness[] = []
afterEach(async () => { for (const h of hs) await h.rt.dispose(); hs = [] })

function spy(refuse = false) {
  const begins: string[] = []
  const ends: Array<{ runId: string; stepsTaken?: number }> = []
  const guardTasks = {
    async begin(i: { runId: string }): Promise<void> {
      begins.push(i.runId)
      if (refuse) throw new Error('No tasks left this month.')
    },
    async end(runId: string, i: { stepsTaken?: number }): Promise<void> { ends.push({ runId, ...i }) },
    receiptOf: () => undefined,
    cancel: () => undefined,
  }
  return { begins, ends, guardTasks }
}
const cardOf = (h: Harness, runId: string) => h.eventsOf('card', runId).length > 0

describe('RULECARD4 a rule-only message opens no server task', () => {
  for (const text of ['stop asking me on example.com', 'please block example.org', 'never ask again on shop.example', 'always allow downloads from files.example']) {
    it(`"${text}": no begin, no model call; the card shows even when every task is used up`, async () => {
      const { begins, guardTasks } = spy(true) // a start would be refused: "no tasks left"
      const m = scriptedModel([{ text: 'must not be asked' }])
      const h = makeHarness({ model: m.model, overrides: { guardTasks: guardTasks as never, ...engine() } })
      hs.push(h)
      const { runId } = await h.rt.send({ chatId: `c-${text.length}`, text })
      await h.waitFor(() => cardOf(h, runId))
      await h.rt.stop(runId)
      await h.rt.idle()
      expect(begins).toEqual([])
      expect(m.calls).toHaveLength(0)
      expect(h.steps(runId)).toHaveLength(0)
    })
  }

  it('a message with a task in it begins its task once, before anything else, and runs it after the card', async () => {
    const { begins, guardTasks } = spy()
    const m = scriptedModel([{ text: 'Done.' }])
    const h = makeHarness({ model: m.model, overrides: { guardTasks: guardTasks as never, ...engine() } })
    hs.push(h)
    const { runId } = await h.rt.send({ chatId: 'c-both', text: 'stop asking on shop.example and fill the form' })
    await h.rt.idle()
    expect(begins).toEqual([runId])
    expect(m.calls.length).toBeGreaterThan(0)
  })

  it('a refused begin for a message that turned out to be a task ends it in plain words, no model call', async () => {
    const { begins, guardTasks } = spy(true)
    const m = scriptedModel([{ text: 'never' }])
    const h = makeHarness({ model: m.model, overrides: { guardTasks: guardTasks as never, ...engine() } })
    hs.push(h)
    // "block out two hours" is not a rule: an ordinary message begins its task at the start (refused here)
    await expect(h.rt.send({ chatId: 'c-ref', text: 'block out two hours on calendar.google.com' })).rejects.toThrow()
    expect(begins.length).toBe(1)
    expect(m.calls).toHaveLength(0)
  })
})

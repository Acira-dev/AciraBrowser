// SPDX-License-Identifier: AGPL-3.0-only
// ORPHAN1 (RULED 14 Dec 2026 by the team): what the next launch tells the server about a task the last run of the app left open comes from the run's OWN record: a run that took tool steps is counted with the real
// number, one that only talked (or was stopped at the plan card) says 0 and is given back, one the store does not know says nothing (the task is then counted: never given back on a doubt).
import { afterEach, describe, expect, it } from 'vitest'
import { makeHarness, scriptedModel, type Harness } from '../runtime/helpers'

let hs: Harness[] = []
afterEach(async () => { for (const h of hs) await h.rt.dispose(); hs = [] })
const stepsOf = (h: Harness, id: string): number | undefined => (h.rt as unknown as { guardStepsOfStored(id: string): number | undefined }).guardStepsOfStored(id)

describe('guardStepsOfStored: the steps of a run the store holds', () => {
  it('a run that did tool steps says how many, a talk-only run says 0, an unknown run says nothing', async () => {
    const { model } = scriptedModel([{ toolCalls: [{ name: 'tabs', args: { action: 'list' } }] }, { toolCalls: [{ name: 'tabs', args: { action: 'list' } }] }, { text: 'Done.' }])
    const h = makeHarness({ model })
    hs.push(h)
    const worked = await h.rt.send({ chatId: 'c-o1', text: 'list my tabs please' })
    await h.waitFor(() => h.events.some((e) => e.type === 'receipt' && e.runId === worked.runId), 8000)
    const n = stepsOf(h, worked.runId)
    expect(n, 'a run that acted records its steps').toBeGreaterThanOrEqual(1)

    const talk = makeHarness({ model: scriptedModel([{ text: 'Hello there.' }]).model })
    hs.push(talk)
    const said = await talk.rt.send({ chatId: 'c-o2', text: 'say hello' })
    await talk.waitFor(() => talk.events.some((e) => e.type === 'receipt' && e.runId === said.runId), 8000)
    expect(stepsOf(talk, said.runId), 'a run that only talked took no step').toBe(0)

    expect(stepsOf(h, 'run-never-existed'), 'a run the store does not know says nothing: counted, not given back').toBeUndefined()
  }, 60_000)
})

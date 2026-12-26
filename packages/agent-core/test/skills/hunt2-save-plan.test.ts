// SPDX-License-Identifier: AGPL-3.0-only
// Agent review 2 (19 Dec 2026), area review, U7: "Save as skill" on a finished task saved NO rules. The panel offers it on the finished run, and the run's end had already cleared its
// task rules (rules.clearTask), so the plan the person approved on the card was lost: a run of the skill showed the card again, and a SCHEDULE of the skill (no card, nobody there) asked for every
// action the approved plan allowed, until each question expired. The plan the run had when it ended is now kept for it (in memory and on the run's row, so a restart keeps it).
// What must not change: an account grant is still never carried into a skill, a deleted chat takes its kept plan with it, and a run whose card was never applied keeps none.
import { describe, expect, it, vi } from 'vitest'
import type { Rule } from '../../src/contracts'
import { SkillService } from '../../src/skills/service'
import { makeHarness, scriptedModel, type MemStore } from '../runtime/helpers'

vi.setConfig({ testTimeout: 30_000 })

const PLAN = [
  { layer: 'task', scope: 'website', origin: 'https://forum.test', actionClass: 'post_publish', decision: 'allow', locked: false, source: 'user' },
  { layer: 'task', scope: 'website', origin: 'https://forum.test', actionClass: 'delete', decision: 'block', locked: false, source: 'user' },
] as const

type H = ReturnType<typeof makeHarness>
const rulesOf = (h: H) => (h.rt as unknown as { rules: { seedTaskRules(id: string, r: unknown[]): void; taskRulesOf(id: string): Rule[] } }).rules
/** As src/compose.ts and mcp/runtime-adapter.ts wire it: the live task rules for "applied card", the run manager's summary. */
function skillsOf(h: H, store: MemStore): SkillService {
  return new SkillService({
    store: store as never,
    activeProfileId: async () => 'p1',
    runtime: {
      appliedCard: (runId: string) => ({ rules: rulesOf(h).taskRulesOf(runId) }),
      runSummary: (runId: string) => h.rt.runSummary(runId),
      startRun: vi.fn(),
    } as never,
  })
}
async function finishedRunWithPlan(h: H, chatId: string, applyCard = true): Promise<string> {
  const { runId } = await h.rt.send({ chatId, text: 'Post our weekly update on https://forum.test' })
  if (applyCard) {
    h.rt.markCardApplied(runId)
    rulesOf(h).seedTaskRules(runId, [...PLAN])
  }
  await h.rt.idle()
  expect(rulesOf(h).taskRulesOf(runId)).toHaveLength(0) // the run's end cleared its live rules (unchanged)
  return runId
}

describe('U7: Save as skill on a finished task keeps the plan the person approved', () => {
  it('the saved skill carries the card\'s rows', async () => {
    const h = makeHarness({ model: scriptedModel([{ text: 'Posted.' }]).model })
    const runId = await finishedRunWithPlan(h, 'chat-u7-a')
    const skill = skillsOf(h, h.store).saveFromRun(runId, { name: 'Weekly update' })
    expect(skill.taskRules.map((r) => [r.origin, r.actionClass, r.decision]).sort()).toEqual([
      ['https://forum.test', 'delete', 'block'],
      ['https://forum.test', 'post_publish', 'allow'],
    ])
    expect(skill.taskRules.every((r) => r.source === 'skill')).toBe(true)
    await h.rt.dispose()
  })
  it('after a restart (the run\'s row keeps the plan)', async () => {
    const h = makeHarness({ model: scriptedModel([{ text: 'Posted.' }]).model })
    const runId = await finishedRunWithPlan(h, 'chat-u7-b')
    await h.rt.dispose()
    const h2 = makeHarness({ store: h.store })
    const skill = skillsOf(h2, h.store).saveFromRun(runId, { name: 'Weekly update' })
    expect(skill.taskRules).toHaveLength(2)
    await h2.rt.dispose()
  })
  it('what must not change: a run whose card was never applied keeps no plan; a deleted chat takes its kept plan with it', async () => {
    const h = makeHarness({ model: scriptedModel([{ text: 'Posted.' }, { text: 'Posted.' }]).model })
    const none = await finishedRunWithPlan(h, 'chat-u7-c', false)
    expect(h.rt.runSummary(none)?.appliedRules).toBeUndefined()
    const kept = await finishedRunWithPlan(h, 'chat-u7-d')
    expect(h.rt.runSummary(kept)?.appliedRules).toHaveLength(2)
    h.rt.deleteChat('chat-u7-d')
    expect((h.rt as unknown as { endedRules: Map<string, unknown> }).endedRules.size).toBe(0)
    h.store.repo('runs').delete(kept) // the chat's rows go with it (chats.delete)
    expect(h.rt.runSummary(kept)).toBeUndefined()
    await h.rt.dispose()
  })
  it('what must not change: a "You asked" Allow from the person\'s words (consent for that task only) is still not carried into a skill (R101 NOFAT)', async () => {
    const h = makeHarness({ model: scriptedModel([{ text: 'Done.' }]).model })
    const { runId } = await h.rt.send({ chatId: 'chat-u7-e', text: 'Post our weekly update on https://forum.test' })
    h.rt.markCardApplied(runId)
    rulesOf(h).seedTaskRules(runId, [{ layer: 'task', scope: 'website', origin: 'https://forum.test', actionClass: 'send_message', decision: 'allow', locked: false, source: 'from_message' }, PLAN[1]])
    await h.rt.idle()
    const skill = skillsOf(h, h.store).saveFromRun(runId, { name: 'Weekly update' }) as { taskRules: Rule[]; droppedGrants?: number }
    expect(skill.taskRules.map((r) => r.actionClass)).toEqual(['delete'])
    expect(skill.droppedGrants).toBe(1)
    await h.rt.dispose()
  })
})

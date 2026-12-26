// SPDX-License-Identifier: AGPL-3.0-only
// 14.12 clarity (found in the schedules walk, 23 Dec): a turn answered without any AI (typed "stop the weekday news schedule") drew "Model changed to unknown". A turn with no model,
// or the core's "unknown", is never a model change; a real change still is.
import { describe, expect, it } from 'vitest'
import { modelSwitchKeysOf } from './Messages'

const run = (provider: string | undefined, notice?: string) => ({ state: 'done', timeline: notice ? [{ kind: 'event', event: { type: 'notice', tpl: notice } }] : [], receipt: provider ? { leaves: { model: { provider } } } : undefined })
const turn = (key: string, runId: string) => ({ key, runId, user: { id: key, role: 'user', parts: [] }, assistants: [] })

describe('the model divider', () => {
  it('no divider for a turn answered without any AI', () => {
    const runs = { r1: run('anthropic:claude-sonnet-5-5'), r2: run('unknown', 'notice.schedule_words'), r3: run('unknown') } as never
    expect(modelSwitchKeysOf([turn('t1', 'r1'), turn('t2', 'r2'), turn('t3', 'r3')] as never, runs)).toEqual([])
  })
  it('a real change still draws it', () => {
    const runs = { r1: run('anthropic:claude-sonnet-5-5'), r2: run('openai:gpt-5') } as never
    expect(modelSwitchKeysOf([turn('t1', 'r1'), turn('t2', 'r2')] as never, runs)).toHaveLength(1)
  })
})

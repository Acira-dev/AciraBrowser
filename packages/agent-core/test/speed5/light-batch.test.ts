// SPDX-License-Identifier: AGPL-3.0-only
// SPEED5 LIGHT: the batch tells the dispatcher which steps are field entries that another action follows (the engine's own marking: a model cannot set it; it only shortens waits).
import { describe, expect, it } from 'vitest'
import type { ToolResult } from '../../src/contracts'
import { type BatchMeta, runSteps } from '../../src/tools/batch'

async function lightOf(steps: Array<Record<string, unknown>>): Promise<Array<boolean | undefined>> {
  const seen: Array<boolean | undefined> = []
  const call = async (tool: string, _args: Record<string, unknown>, meta: BatchMeta): Promise<ToolResult> => {
    if (meta.purpose === 'step') seen.push(meta.light)
    return { ok: true, delivery: 'done', data: { text: tool === 'grep' ? 'x' : 'done', effect: 'page_changed' } }
  }
  await runSteps({ steps: steps as never, batchId: 'b1', call })
  return seen
}

describe('SPEED5 LIGHT: which batch steps settle lightly', () => {
  it('a fill followed by another action is light; the last action is not; a click is never marked', async () => {
    expect(await lightOf([{ kind: 'fill', ref: 'e1', text: 'mouse' }, { kind: 'press', key: 'Enter' }])).toEqual([true, undefined])
    expect(await lightOf([{ kind: 'fill', ref: 'e1', text: 'a' }, { kind: 'type', ref: 'e2', text: 'b' }, { kind: 'click', ref: 'e3' }])).toEqual([true, true, undefined])
    expect(await lightOf([{ kind: 'click', ref: 'e1' }, { kind: 'fill', ref: 'e2', text: 'a' }])).toEqual([undefined, undefined])
  })
  it('a fill whose only later steps are reads is the last action: full settle', async () => {
    expect(await lightOf([{ kind: 'fill', ref: 'e1', text: 'a' }, { tool: 'grep', pattern: 'x' }])).toEqual([undefined, undefined])
  })
  it('a field entry inferred from the shape (fields[] / ref + text) counts as a fill', async () => {
    expect(await lightOf([{ fields: [{ ref: 'e1', text: 'a' }, { ref: 'e2', text: 'b' }] }, { kind: 'click', ref: 'e3' }])).toEqual([true, undefined])
    expect(await lightOf([{ ref: 'e1', text: 'a' }, { kind: 'press', key: 'Enter' }])).toEqual([true, undefined])
  })
  it('a single (non-batch) call is never light', async () => {
    const seen: BatchMeta[] = []
    await runSteps({ steps: [{ kind: 'fill', ref: 'e1', text: 'a' }] as never, batchId: 'b2', call: async (_t, _a, meta) => { seen.push(meta); return { ok: true, delivery: 'done', data: { text: 'ok' } } } })
    expect(seen.every((m) => m.light === undefined)).toBe(true)
  })
})

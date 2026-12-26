// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-ACP (founder W7): a coding agent's models are shown with proper names ("Sonnet 4.6", "Default · Opus 4.7", never a bare "sonnet"), one row per model the agent
// REPORTED, the one it runs on named; nothing the agent did not report is ever added. Shapes are the real replies of the real adapters (22 Nov 2026).
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { readModels } from '../../src/acp/client'
import { nameInList, presentModels, reportedModelName } from '../../src/acp/model-names'

/** @agentclientprotocol/claude-agent-acp 0.107.3 with Claude Code 2.1.119: the `model` config option of session/new, as received. */
const CLAUDE_REAL = [
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Manual' }] },
  {
    id: 'model', name: 'Model', description: 'AI model to use', category: 'model', type: 'select', currentValue: 'sonnet',
    options: [
      { value: 'default', name: 'Default (recommended)', description: 'Opus 4.7 with 1M context · Most capable for complex work' },
      { value: 'sonnet', name: 'Sonnet 4.6', description: 'Sonnet 4.6 · Best for everyday tasks' },
      { value: 'haiku', name: 'Haiku 4.5', description: 'Haiku 4.5 · Fastest for quick answers' },
    ],
  },
]

describe('names of a coding agent\'s models', () => {
  it('Claude Code as it really answers: "Default (recommended)" says what it is, the aliases carry their version, the current one is named', () => {
    const r = readModels(undefined, CLAUDE_REAL)
    expect(r.currentModel).toBe('sonnet')
    const shown = presentModels(r.models!, r.currentModel)
    expect(shown.map((m) => [m.id, m.name])).toEqual([['default', 'Default · Opus 4.7'], ['sonnet', 'Sonnet 4.6'], ['haiku', 'Haiku 4.5']])
    expect(nameInList(shown, r.currentModel)).toBe('Sonnet 4.6') // what the chip and "which model are you?" say
  })

  it('an account whose aliases arrive with no name of their own (the founder\'s menu showed a bare "sonnet"): the alias in capitals, its version when a description gives it', () => {
    const options = [
      { value: 'default', name: 'Default (recommended)', description: 'Opus 4.7 with 1M context · Most capable for complex work' },
      { value: 'opus', name: 'Opus 4.7' },
      { value: 'haiku', name: 'Haiku 4.5' },
    ]
    const r = readModels(undefined, [{ id: 'model', category: 'model', type: 'select', currentValue: 'sonnet', options }])
    const shown = presentModels(r.models!, r.currentModel)
    // the model it runs on is always a row (the agent reported it as its current one), named; nothing else is invented
    expect(shown.map((m) => [m.id, m.name])).toEqual([['default', 'Default · Opus 4.7'], ['opus', 'Opus 4.7'], ['haiku', 'Haiku 4.5'], ['sonnet', 'Sonnet']])
    expect(reportedModelName({ id: 'sonnet', name: 'sonnet', description: 'Sonnet 4.6 · Best for everyday tasks' })).toBe('Sonnet 4.6')
    expect(reportedModelName({ id: 'sonnet', name: 'sonnet' })).toBe('Sonnet')
  })

  it('is idempotent (a list saved by this build is shown the same when read again), and a "Default" with no description stays "Default"', () => {
    const once = presentModels(readModels(undefined, CLAUDE_REAL).models!, 'sonnet')
    expect(presentModels(once, 'sonnet')).toEqual(once)
    expect(reportedModelName({ id: 'default', name: 'Default' })).toBe('Default')
  })

  it('Codex as it really answers: one row per model (the effort is split off), with the agent\'s own names', () => {
    const real = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/codex-session-new.real.json', import.meta.url)), 'utf8')) as { models?: unknown; configOptions?: unknown }
    const r = readModels(real.models, real.configOptions)
    const shown = presentModels(r.models!, r.currentModel)
    expect(shown.length).toBeGreaterThan(1)
    expect(new Set(shown.map((m) => m.id)).size).toBe(shown.length) // one row per model, not per effort
    for (const m of shown) expect(m.name).not.toMatch(/\((?:low|medium|high|xhigh|max|ultra)\)/)
    expect(r.efforts?.length).toBeGreaterThan(1) // the efforts are a separate list
  })

  it('an agent that reports no models lists none (nothing is invented)', () => {
    expect(readModels(undefined, [])).toEqual({})
    expect(presentModels([], undefined)).toEqual([])
  })
})

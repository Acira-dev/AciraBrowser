// SPDX-License-Identifier: AGPL-3.0-only
// Q2: a Qwen3 model on this computer is asked without thinking (it only costs time for a fixed-schema fact extraction); nothing else changes.
import { describe, expect, it, vi } from 'vitest'
import type { ResolvedProvider } from '../../src/contracts'

const seen: Array<{ system?: string }> = []
vi.mock('../../src/agent/structured', () => ({
  generateStructured: async (req: { system?: string }) => {
    seen.push({ system: req.system })
    return { ok: false, code: 'timeout', reason: 'stub' }
  },
}))

import { structuredCallerFrom } from '../../src/quarantine/structured-adapter'
import { z } from 'zod'

const call = async (p: ResolvedProvider): Promise<string | undefined> => {
  seen.length = 0
  const caller = structuredCallerFrom({ resolver: () => p })
  await caller({ role: 'investigator', label: 'analyst', schema: z.object({}), system: 'SYSTEM TEXT', prompt: 'x', tools: {}, signal: new AbortController().signal, timeoutMs: 1000 } as never)
  return seen[0]?.system
}

describe('local Qwen3: no thinking for the investigator', () => {
  it('Ollama / LM Studio with a qwen3 model: the soft switch leads the system prompt', async () => {
    expect(await call({ id: 'p', kind: 'ollama', model: 'acira-qwen3-8b-16k' })).toBe('/no_think\nSYSTEM TEXT')
    expect(await call({ id: 'p', kind: 'lmstudio', model: 'qwen/Qwen3-14B' })).toBe('/no_think\nSYSTEM TEXT')
  })

  it('any other model, and a cloud model with qwen3 in its name, is untouched', async () => {
    expect(await call({ id: 'p', kind: 'ollama', model: 'llama3.2' })).toBe('SYSTEM TEXT')
    expect(await call({ id: 'p', kind: 'openrouter', model: 'qwen/qwen3-235b' })).toBe('SYSTEM TEXT')
    expect(await call({ id: 'p', kind: 'anthropic', model: 'claude-haiku-5-5' })).toBe('SYSTEM TEXT')
  })
})

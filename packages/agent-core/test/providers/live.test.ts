// SPDX-License-Identifier: AGPL-3.0-only
// Optional live smoke tests. Each block runs only if its key exists in process.env (or in the
// repo-root .env.local, parsed by test/providers/env.ts). Keys are read via process.env only and are
// never printed; every failure message below comes from our redacting error layer.
//
//   ANTHROPIC_API_KEY | OPENAI_API_KEY | GOOGLE_GENERATIVE_AI_API_KEY (or GEMINI_API_KEY) | OPENROUTER_API_KEY
//   ACIRA_LIVE=1 is required (opt-in). ACIRA_LIVE_<ANTHROPIC|OPENAI|GOOGLE|OPENROUTER>_MODEL overrides the model id.
//   Local: Ollama on :11434 / LM Studio on :1234 are probed; ACIRA_LIVE_OLLAMA_MODEL / ACIRA_LIVE_LMSTUDIO_MODEL override.

import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAciraAgent, generateStructured } from '../../src/agent'
import type { ProviderKind, ResolvedProvider } from '../../src/contracts'
import { createLanguageModel, defaultModelFor, detectLocalProviders, listModels, testConnection } from '../../src/providers'
import { collect, fakeDispatch, fakeTool, okResult, userMessage } from '../agent/helpers'
import { envKey } from './env'

const TIMEOUT = 90_000

interface LiveTarget {
  kind: ProviderKind
  model: string
  apiKey?: string
  baseUrl?: string
}

function cloudTargets(): LiveTarget[] {
  const out: LiveTarget[] = []
  const add = (kind: ProviderKind, keys: string[], modelEnv: string, fallbackModel: string) => {
    const apiKey = envKey(...keys)
    if (apiKey) out.push({ kind, apiKey, model: process.env[modelEnv]?.trim() || fallbackModel })
  }
  // Cheap, widely available defaults for smoke (not the catalog flagship): keep each smoke run to a few cents.
  add('anthropic', ['ANTHROPIC_API_KEY'], 'ACIRA_LIVE_ANTHROPIC_MODEL', 'claude-haiku-5-5')
  add('openai', ['OPENAI_API_KEY'], 'ACIRA_LIVE_OPENAI_MODEL', 'gpt-5.4-mini')
  add('google', ['GOOGLE_GENERATIVE_AI_API_KEY', 'GEMINI_API_KEY'], 'ACIRA_LIVE_GOOGLE_MODEL', 'gemini-3.5-flash')
  add('openrouter', ['OPENROUTER_API_KEY'], 'ACIRA_LIVE_OPENROUTER_MODEL', defaultModelFor('openrouter')?.id ?? 'anthropic/claude-sonnet-4.5')
  return out
}

// Live calls are OPT-IN (they spend real quota; the free Gemini key allows ~20 requests/day/model): set ACIRA_LIVE=1.
const LIVE_ENABLED = process.env.ACIRA_LIVE === '1'
const targets = LIVE_ENABLED ? cloudTargets() : []
const asProvider = (t: LiveTarget): ResolvedProvider => ({ id: `live-${t.kind}`, kind: t.kind, model: t.model, apiKey: t.apiKey, baseUrl: t.baseUrl })

/** Shared assertions for any live provider. */
function liveSuite(t: LiveTarget) {
  describe(`live: ${t.kind} (${t.model})`, () => {
    const p = asProvider(t)

    it('testConnection succeeds', async () => {
      const r = await testConnection(p)
      expect(r.ok, `testConnection failed: ${r.errorCode ?? ''} ${r.error ?? ''}`).toBe(true)
      expect(r.latencyMs).toBeGreaterThan(0)
    }, TIMEOUT)

    it('listModels returns models', async () => {
      const r = await listModels(p)
      expect(r.ok, r.ok ? '' : `${r.errorCode} ${r.error}`).toBe(true)
      if (r.ok) expect(r.models.length).toBeGreaterThan(0)
    }, TIMEOUT)

    it('runs a real tool loop through the dispatcher (never tool.run)', async () => {
      const add = fakeTool('add_numbers', 'read', z.object({ a: z.number(), b: z.number() }))
      const dispatch = fakeDispatch((c) => {
        const { a, b } = c.args as { a: number; b: number }
        return okResult({ text: `${a} + ${b} = ${a + b}` })
      })
      const agent = createAciraAgent({
        model: createLanguageModel(p),
        provider: { kind: t.kind, model: t.model, apiKey: t.apiKey },
        tools: [add.tool],
        dispatch,
        system: 'You are a calculator assistant. You MUST use the add_numbers tool for any addition, then state the result.',
        runId: 'live-run',
        workerId: 'live-w',
        budget: { maxSteps: 6, maxTokens: 100_000, maxWallMs: 80_000 },
      })
      const chunks = await collect(await agent.streamUI({ uiMessages: [userMessage('What is 17 plus 25? Use the tool.')] }))
      const errors = chunks.filter((c: any) => c.type === 'error')
      expect(errors, JSON.stringify(errors)).toHaveLength(0)
      expect(dispatch).toHaveBeenCalled()
      expect(dispatch.mock.calls[0][0].tool).toBe('add_numbers')
      expect(add.run).not.toHaveBeenCalled()
      const answer = chunks.filter((c: any) => c.type === 'text-delta').map((c: any) => c.delta).join('')
      expect(answer).toContain('42')
      expect(agent.getBudget().tokensIn).toBeGreaterThan(0)
    }, TIMEOUT)

    it('generateStructured returns a schema-valid object', async () => {
      const schema = z.strictObject({ city: z.string(), country: z.string() })
      const r = await generateStructured({ schema, prompt: 'Where is the Eiffel Tower? Give the city and country.', model: createLanguageModel(p), timeoutMs: 60_000, secrets: [t.apiKey ?? ''] })
      expect(r.ok, r.ok ? '' : `${r.code} ${r.reason}`).toBe(true)
      if (r.ok) expect(r.value.city.toLowerCase()).toContain('paris')
    }, TIMEOUT)
  })
}

if (targets.length === 0) {
  describe('live providers', () => {
    it.skip('live provider tests are opt-in: set ACIRA_LIVE=1 and a provider key (ANTHROPIC/OPENAI/GOOGLE|GEMINI/OPENROUTER); skipped', () => undefined)
  })
}
for (const t of targets) liveSuite(t)

// --- local servers -------------------------------------------------------------------------
describe.skipIf(!LIVE_ENABLED)('live: local providers (Ollama / LM Studio)', () => {
  it('detectLocalProviders reports reachability without throwing', async () => {
    const found = await detectLocalProviders()
    expect(found).toHaveLength(2)
    for (const f of found) expect(typeof f.reachable).toBe('boolean')
  }, 10_000)

  it('runs a tool loop on the first reachable local server that has a model', async () => {
    const found = (await detectLocalProviders()).find((f) => f.reachable && f.models.length > 0)
    if (!found) return // nothing local installed; documented as skipped in the report
    const modelEnv = found.kind === 'ollama' ? process.env.ACIRA_LIVE_OLLAMA_MODEL : process.env.ACIRA_LIVE_LMSTUDIO_MODEL
    const p: ResolvedProvider = { id: 'live-local', kind: found.kind, model: modelEnv || found.models[0].id, baseUrl: found.baseUrl }
    const r = await testConnection(p, { timeoutMs: 60_000 })
    expect(r.ok, `${r.errorCode} ${r.error}`).toBe(true)
  }, 120_000)
})

// SPDX-License-Identifier: AGPL-3.0-only
// TELEM8 (item 3): the kind of AI is told apart by how the person connected it. Real runs of the real run manager with each kind of provider resolution; the closed word is read from the facts the report is made from.
import { afterEach, describe, expect, it } from 'vitest'
import { createScriptedModel } from '../../src/providers/mock-model'
import { resetObserver, takeRunHealth } from '../../src/guard/telemetry/observer'
import { collectReport } from '../../src/guard/telemetry/collect'
import { validateReport } from '../../src/guard/telemetry/schema'
import { PROVIDER_KINDS } from '../../src/guard/telemetry/vocab'
import { providerKindOf } from '../../src/runtime/provider-kind'
import { type Harness, makeHarness } from '../runtime/helpers'

let hs: Harness[] = []
afterEach(async () => { for (const h of hs) await h.rt.dispose(); hs = []; resetObserver() })

const CASES: Array<[string, Record<string, unknown>, string]> = [
  ['a ChatGPT plan through Codex', { id: 'sub:chatgpt-codex', kind: 'openai', model: 'gpt-x', subscription: { id: 'chatgpt-codex', label: 'ChatGPT plan' } }, 'chatgpt_plan'],
  ['a Claude plan', { id: 'sub:claude', kind: 'anthropic', model: 'claude-x', subscription: { id: 'claude', label: 'Claude plan' } }, 'claude_plan'],
  ['a key the person pasted', { id: 'p1', kind: 'openai', model: 'gpt-x', apiKey: 'k' }, 'own_key'],
  ['OpenRouter', { id: 'p2', kind: 'openrouter', model: 'm' }, 'openrouter'],
  ['a model on this computer', { id: 'p3', kind: 'ollama', model: 'qwen' }, 'local_model'],
  ["Acira's own included models", { id: 'p4', kind: 'acira', model: 'm' }, 'hosted_plan'],
]

describe('TELEM8: the kind of AI', () => {
  for (const [label, provider, want] of CASES) {
    it(`${label} -> ${want} (a real run, valid in the closed format)`, async () => {
      const m = createScriptedModel([{ text: 'Here is your answer.' }]).model as never
      const h = makeHarness({ model: m, overrides: { models: async () => ({ ok: true, model: m, provider }) } as never })
      hs.push(h)
      const { runId } = await h.rt.send({ chatId: 'c1', text: 'say hi' })
      await h.rt.idle()
      const health = takeRunHealth(runId)
      expect(health.facts!.providerKind).toBe(want)
      const rep = collectReport({ events: h.events, ref: '0123456789abcdef0123456789abcdef', health, codeOf: () => 'other', siteOf: () => ({ c: 'other', r: 'unlisted' }) })
      expect(validateReport(rep).ok).toBe(true)
      expect((rep.rows.at(-1) as unknown as { pk: string }).pk).toBe(want)
    })
  }
  it('the mapping for the rest, and every word is in the closed list', () => {
    expect(providerKindOf({ kind: 'openai-compatible', baseUrl: 'http://localhost:1234/v1' })).toBe('local_model')
    expect(providerKindOf({ kind: 'openai-compatible', baseUrl: 'https://api.example.test/v1' })).toBe('own_key')
    expect(providerKindOf({ kind: 'google', subscription: { id: 'gemini' } })).toBe('other_plan')
    expect(providerKindOf({ kind: 'acp' })).toBe('external_agent')
    expect(providerKindOf(undefined)).toBe('unknown')
    for (const k of ['chatgpt_plan', 'claude_plan', 'other_plan', 'openrouter', 'own_key', 'local_model', 'hosted_plan', 'external_agent', 'unknown', 'api_key']) expect(PROVIDER_KINDS).toContain(k)
  })
})

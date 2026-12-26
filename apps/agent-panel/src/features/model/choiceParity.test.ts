// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-14: the New Tab box's controls row (src/features/agent-choice) and this panel's composer chips say the same words and follow the same rules: the pure ones live in
// ONE module (agent-choice/names.ts) that modelChoice.ts delegates to, the posture words are the catalog's (the same ids first-run setup uses), and the provider names agree with the templates.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PROVIDER_NAME_TABLE, POSTURE_LINE_ID, POSTURE_NAME_ID, chipLabel as sharedChipLabel, connectionTitle as sharedTitle, prettyModel as sharedPretty } from '@browser/features/agent-choice/names'
import { chipLabel, connectionTitle, looksRaw, oneRowPerModel, prettyModel, sameModel, shortModelName } from './modelChoice'
import { PROVIDER_TEMPLATES, ACIRA_TEMPLATE } from './providerTemplates'
import { POSTURE_CHIP, POSTURE_LINE } from '../../chat/ChipRow'
import type { ProviderInfo } from '../../ipc/types'

const here = path.dirname(fileURLToPath(import.meta.url))
const en = JSON.parse(readFileSync(path.resolve(here, '../../../../../src/i18n/en.json'), 'utf8')) as Record<string, string>

const row = (over: Partial<ProviderInfo> = {}): ProviderInfo => ({ id: 'p', kind: 'anthropic', model: 'claude-sonnet-5-5', hasKey: true, ...over })

describe('the panel\'s chips and the New Tab box\'s controls row share their words and rules', () => {
  it('the posture words are the catalog\'s, the very ones the panel\'s chip shows', () => {
    for (const posture of ['read_only', 'ask_first', 'skip_confirmations'] as const) {
      expect(en[POSTURE_NAME_ID[posture]]).toBe(POSTURE_CHIP[posture])
      expect(en[POSTURE_LINE_ID[posture]]).toBe(POSTURE_LINE[posture])
    }
  })

  it('the model names: the panel\'s functions ARE the shared ones', () => {
    for (const id of ['claude-sonnet-5-5', 'gpt-5.4-mini', 'gemini-2.5-flash', 'acira-qwen3-8b-16k', 'qwen3:8b', 'qa-model', '']) expect(prettyModel(id)).toBe(sharedPretty(id))
    expect(shortModelName('Claude Sonnet 5.5')).toBe('Sonnet 5.5')
    expect(looksRaw('qa-model')).toBe(true)
    expect(sameModel('qwen3:8b:latest', 'qwen3:8b')).toBe(true)
    expect(oneRowPerModel([{ id: 'a', name: 'X' }, { id: 'acira-a-16k', name: 'X' }], 'a').length).toBe(1)
  })

  it('a connection\'s chip label and switcher title agree for every shape of provider', () => {
    const rows: Array<[ProviderInfo, string]> = [
      [row(), 'Claude Sonnet 5.5'],
      [row({ kind: 'openai', model: 'gpt-5.4-mini' }), 'GPT-5.4 mini'],
      [row({ kind: 'ollama', model: 'qwen3:8b', local: true }), 'Qwen3 8B'],
      [row({ kind: 'openai-compatible', label: 'QA mock model', model: 'qa-model' }), 'qa-model'],
      [row({ kind: 'openai', model: 'GPT-5.4', subscription: { id: 'chatgpt', name: 'ChatGPT', planLabel: 'Plus', status: 'connected' } }), 'GPT-5.4'],
      [row({ kind: 'acira', model: 'acira-auto' }), 'Acira Auto'],
      [row({ kind: 'openai-compatible', preset: 'groq', presetName: 'Groq', model: 'llama-3.3-70b' }), 'llama-3.3-70b'],
    ]
    for (const [p, model] of rows) {
      const facts = { kind: p.kind, label: p.label, local: p.local, subscriptionName: p.subscription?.name, presetName: p.presetName }
      expect(chipLabel(p, model)).toBe(sharedChipLabel(facts, model))
      expect(connectionTitle(p)).toBe(sharedTitle(facts))
    }
  })

  it('the provider names agree with the templates (the one table the shared module keeps)', () => {
    for (const t of [...PROVIDER_TEMPLATES, ACIRA_TEMPLATE]) expect(PROVIDER_NAME_TABLE[t.kind]).toBe(t.name)
  })
})

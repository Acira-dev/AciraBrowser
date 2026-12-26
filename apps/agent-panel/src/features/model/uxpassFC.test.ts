// SPDX-License-Identifier: AGPL-3.0-only
// UX pass FC: the words a person reads for a model and for a refused key (U3-02, U3-10, U1-12, U3-27).
import { afterEach, describe, expect, it } from 'vitest'
import type { ProviderInfo } from '../../ipc/types'
import { appStore } from '../../state/app'
import { keyErrorWords } from './keyError'
import { chipLabel, looksRaw, oneRowPerModel, plainModelName, prettyModel } from './modelChoice'
import { twelveHour } from '../schedules/model'

const local = (over: Partial<ProviderInfo> = {}): ProviderInfo => ({ id: 'p2', kind: 'ollama', model: 'acira-qwen3-8b-16k', hasKey: false, local: true, label: 'Ollama on my PC', ...over }) as ProviderInfo
const claude: ProviderInfo = { id: 'p1', kind: 'anthropic', model: 'claude-sonnet-5-5', hasKey: true } as ProviderInfo
afterEach(() => appStore.set(s => ({ ...s, providers: [] })))

describe('model names', () => {
  it('a prepared copy and its original are one model with one name', () => {
    expect(prettyModel('acira-qwen3-8b-16k')).toBe('Qwen3 8B')
    expect(prettyModel('acira-qwen3-8b-16k:latest')).toBe('Qwen3 8B')
    expect(prettyModel('qwen3:8b')).toBe('Qwen3 8B')
    expect(looksRaw('qa-model')).toBe(true)
    expect(looksRaw('Qwen3 8B')).toBe(false)
    const rows = oneRowPerModel([{ id: 'qwen3:8b', name: 'Qwen3 8B' }, { id: 'acira-qwen3-8b-16k', name: 'Qwen3 8B' }], 'acira-qwen3-8b-16k')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: 'acira-qwen3-8b-16k', name: 'Qwen3 8B', aliases: ['qwen3:8b'] })
    expect(oneRowPerModel([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], 'a')).toHaveLength(2)
  })

  it('the chip says the AI the person named, then its model; a hosted model name stands alone; a raw id gives way to the AI', () => {
    expect(chipLabel(local(), 'Qwen3 8B')).toBe('Ollama on my PC · Qwen3 8B')
    expect(chipLabel(local({ label: undefined }), 'Qwen3 8B')).toBe('Ollama · Qwen3 8B')
    expect(chipLabel(claude, 'Claude Sonnet 5.5')).toBe('Claude Sonnet 5.5')
    expect(chipLabel({ id: 'p3', kind: 'openai-compatible', model: 'qa-model', hasKey: true, label: 'QA mock model' } as ProviderInfo, 'qa-model')).toBe('QA mock model')
  })

  it('the ledger’s "kind/model" strings read as the person’s own AI, never as a provider kind', () => {
    appStore.set(s => ({ ...s, providers: [local(), claude] }))
    expect(plainModelName('p2')).toBe('Ollama on my PC · Qwen3 8B')
    expect(plainModelName('ollama/acira-qwen3-8b-16k')).toBe('Ollama on my PC · Qwen3 8B')
    expect(plainModelName('anthropic/claude-sonnet-5-5')).toBe('Claude Sonnet 5.5')
    expect(plainModelName('openai/gpt-5.4-mini')).toBe('GPT-5.4 mini')
    expect(plainModelName('acira/fast')).toBe('Acira AI')
  })
})

describe('refused keys', () => {
  it('say the AI does not recognise the key and what to do, not the provider’s header name', () => {
    const w = keyErrorWords({ who: 'Anthropic', detail: 'invalid x-api-key' })
    expect(w).toMatchObject({ key: true })
    expect(w.text).toBe('Anthropic does not recognize this key. Check for a missing character or a space, or make a new key.')
    expect(w.text).not.toMatch(/x-api-key/)
  })
  it('other failures name their own next step and never blame the key', () => {
    expect(keyErrorWords({ who: 'Groq', code: 'timeout', detail: 'Timed out after 15s' })).toMatchObject({ key: false, text: 'Couldn’t reach Groq. Check your internet connection, then try again.' })
    expect(keyErrorWords({ who: 'Groq', code: 'provider_unavailable', detail: 'HTTP 503' }).text).toMatch(/Try again in a moment/)
    expect(keyErrorWords({ who: 'OpenAI', detail: 'You exceeded your current quota' }).text).toMatch(/no credit left/)
    expect(keyErrorWords({ who: 'x', local: true, name: 'Ollama', baseUrl: 'http://127.0.0.1:11434' }).text).toBe('Couldn’t reach Ollama at http://127.0.0.1:11434. Check that it is running, then try again.')
  })
})

describe('clock times', () => {
  it('read as 12-hour times wherever a schedule is described', () => {
    expect(twelveHour('Every weekday at 08:00')).toBe('Every weekday at 8:00 AM')
    expect(twelveHour('Every day at 9:00')).toBe('Every day at 9:00 AM')
    expect(twelveHour('Mon 17 Nov at 17:30')).toBe('Mon 17 Nov at 5:30 PM')
    expect(twelveHour('Every day at 8:00 AM')).toBe('Every day at 8:00 AM')
  })
})

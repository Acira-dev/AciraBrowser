// @vitest-environment jsdom
// MODEL-MENU2: a coding agent that was just connected shows a quiet loading row (not an empty list, not "Uses its own setting") until its models are read.
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ModelMenu } from '@browser/features/agent-choice/ModelMenu'
import { withLevel } from '@browser/features/agent-choice/menu'

const noop = () => undefined
const words: Record<string, string> = { 'mm.level.high': 'High', 'mm.level.low': 'Low', 'mm.level.xhigh': 'Extra high' }
const t = (id: string): string => words[id] ?? id

describe('model menu: models still loading', () => {
  it('shows one quiet status row, never the "own setting" row, while loading', () => {
    render(<ModelMenu current={{ key: 'a:codex', title: 'Codex', mark: 'codex', models: [], modelId: '', loading: true, ownSetting: "Uses Codex's own setting" }} others={[]} onModel={noop} onEffort={noop} onAi={noop} onAdd={noop} />)
    expect(screen.getByRole('status')).toHaveTextContent(/loading models/i)
    expect(screen.queryByText(/own setting/)).toBeNull()
  })
  it('without the flag an agent with no list keeps its "own setting" row', () => {
    render(<ModelMenu current={{ key: 'a:codex', title: 'Codex', mark: 'codex', models: [], modelId: '', ownSetting: "Uses Codex's own setting" }} others={[]} onModel={noop} onEffort={noop} onAi={noop} onAdd={noop} />)
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByText(/own setting/)).toBeInTheDocument()
  })
})

describe('withLevel: the model with its Thinking level', () => {
  it('appends the level, words a hosted agent\'s own level once, and leaves a label with no level alone', () => {
    expect(withLevel(t, 'Sonnet 5.5', 'high')).toBe('Sonnet 5.5 · High')
    expect(withLevel(t, 'Codex CLI · 6.1 Sol · high', undefined)).toBe('Codex CLI · 6.1 Sol · High')
    expect(withLevel(t, 'Codex CLI · 6.1 Sol · high', 'high')).toBe('Codex CLI · 6.1 Sol · High')
    expect(withLevel(t, 'Codex · 6.1 Sol', 'low')).toBe('Codex · 6.1 Sol · Low')
    expect(withLevel(t, 'Qwen3 8B', undefined)).toBe('Qwen3 8B')
    expect(withLevel(t, 'Qwen3 8B', 'not-a-level')).toBe('Qwen3 8B')
    expect(withLevel(t, '', 'high')).toBe('')
  })
})

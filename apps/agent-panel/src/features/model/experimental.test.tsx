// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Local / small-context models are flagged `experimental` by main: badge + one-line tip in the picker and in Settings.
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProfileRef } from '@contracts'
import { ModelChip } from './ModelChip'
import { normalizeProvider } from '../../ipc/normalize'
import type { ProviderInfo } from '../../ipc/types'
import { buildRegistry, setRegistryForTests } from '../../app/registry'
import { setIpcForTests } from '../../ipc/client'
import { LiveMeta } from '../../run/StatusLine'
import { appStore } from '../../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../../state/runs'
import { ModelSection } from './ModelSection'

const claude: ProviderInfo = { id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }
const local: ProviderInfo = { id: 'p2', kind: 'ollama', model: 'llama3.1:8b', hasKey: false, local: true, experimental: true }

beforeEach(() => { setRegistryForTests(buildRegistry({})); setIpcForTests({ invoke: (async () => ({ models: [] })) as never }) })
afterEach(() => { setRegistryForTests(undefined); setIpcForTests(undefined) })

describe('experimental models', () => {
  it('the flag survives normalization and is never invented', () => {
    expect(normalizeProvider({ id: 'a', kind: 'ollama', model: 'm', experimental: true })?.experimental).toBe(true)
    expect(normalizeProvider({ id: 'a', kind: 'ollama', model: 'm' })?.experimental).toBeUndefined()
    expect(normalizeProvider({ id: 'a', kind: 'ollama', model: 'm', experimental: 'yes' })?.experimental).toBeUndefined()
  })

  it('the model switcher never tags a connection "Experimental" (100 §3.5: that stays in Settings)', async () => {
    appStore.set(s => ({ ...s, chatId: 'c1', providers: [claude], prefs: {}, settings: {} }))
    const { unmount } = render(<ModelChip chatId="c1" />)
    fireEvent.click(screen.getByRole('button', { name: /^Model:/ }))
    await screen.findByRole('dialog', { name: 'Choose a model' })
    expect(screen.queryByText('Experimental')).toBeNull()
    unmount()
    appStore.set(s => ({ ...s, providers: [claude, local] }))
    render(<ModelChip chatId="c1" />)
    fireEvent.click(screen.getByRole('button', { name: /^Model:/ }))
    await screen.findByRole('dialog', { name: 'Choose a model' })
    expect(screen.queryByText('Experimental')).toBeNull()
  })

  it('Model settings badge the provider and repeat the tip on its row', () => {
    appStore.set(s => ({ ...s, providers: [claude, local], settings: {} }))
    render(<ModelSection />)
    const rows = document.querySelectorAll('.ap-provider')
    expect(rows[0]!.textContent).not.toContain('Experimental')
    expect(rows[1]!.textContent).toContain('Experimental')
    expect(rows[1]!.querySelector('[data-testid="experimental-tip"]')).toHaveTextContent('Works best with Claude, GPT or Gemini.')
  })
})

describe('run cost in the status line', () => {
  const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
  const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq })
  beforeEach(() => resetRunsForTests())

  it('shows "about $X so far (estimate)" once a budget event carries a cost, never before, never precise', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, { ...b(2), type: 'tab.claimed', tabId: 't', profile: HOME, workerId: 'w', mode: 'owned' }])
    // 98 D19: while Acira works the run's facts (the cost estimate included) are the live line's meta line, LiveMeta
    const { rerender } = render(<LiveMeta run={runsStore.get().runs.r1!} />)
    expect(screen.queryByTestId('status-cost')).toBeNull()
    ingestEvents([{ ...b(3), type: 'budget', steps: 3, maxSteps: 60, tokensIn: 9000, tokensOut: 400, elapsedMs: 5000, costUsd: 0.0231, cachedInputTokens: 4000 } as never])
    rerender(<LiveMeta run={runsStore.get().runs.r1!} />)
    expect(screen.getByTestId('status-cost')).toHaveTextContent('about $0.02 so far (estimate)')
    expect(screen.getByTestId('status-cost')).toHaveAttribute('title', expect.stringContaining('not a charge'))
  })
})

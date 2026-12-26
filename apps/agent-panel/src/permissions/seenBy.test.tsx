// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-B (council 111, gap 4.1): the task card says, quietly, who reads this task's pages: a model on this computer, or the model's company; a site of the card that stays on
// this computer unless the person allows it is named. One sentence from the catalogs, the card's own quiet-line style (no new visual language).
import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionCard as Card } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore } from '../state/app'
import { PermissionCard } from './PermissionCard'
import { openMay } from './testMay'

const card = (seenBy?: Card['seenBy']): Card => ({
  cardId: 'k1', runId: 'r1', revision: 1, sites: ['https://secure.chase.com'], profiles: [], hiddenDefaults: 0, state: 'draft', raisedBy: 'engine',
  rows: [{ rule: { id: 'r1', revision: 1, layer: 'task', scope: 'general', actionClass: 'read', decision: 'allow', locked: false, source: 'acira_default', createdAt: 0 }, provenance: 'acira_default', suggested: false }],
  ...(seenBy ? { seenBy } : {}),
} as Card)

beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ available: true, invoke: vi.fn(async () => undefined) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  appStore.set(s => ({ ...s, chatId: 'c1', settingsSection: undefined }))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('the "seen by" line of the task card', () => {
  it('a model on this computer: "Pages are read on this computer (...)"', () => {
    render(<PermissionCard card={card({ model: 'ollama/qwen3:8b', local: true })} chatId="c1" interactive />)
    openMay()
    expect(screen.getByTestId('card-seen-by').textContent).toMatch(/^Pages are read on this computer \(.+\)\.$/)
  })

  it('a model in the cloud: "Pages are read by ...", and a site that stays on this computer is named', () => {
    render(<PermissionCard card={card({ model: 'anthropic/claude-sonnet-5-5', local: false, stays: ['chase.com'] })} chatId="c1" interactive />)
    const line = screen.getByTestId('card-seen-by').textContent ?? ''
    expect(line).toMatch(/^Pages are read by .+\. Pages from chase\.com stay on this computer unless you allow them\.$/)
  })

  it('no line when the core did not say (an older core, a card of saved rules)', () => {
    render(<PermissionCard card={card()} chatId="c1" interactive />)
    expect(screen.queryByTestId('card-seen-by')).toBeNull()
  })
})

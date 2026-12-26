// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// S2: the one-tap site posture chip and its effective-rules popover.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { appStore } from '../../state/app'
import { SitePostureChip, type SiteExplanationView } from './SitePosture'

const bank: SiteExplanationView = {
  ok: true,
  origin: 'https://secure.chase.com',
  posture: 'sensitive',
  sensitive: { category: 'banking', label: 'Banking and finance', relaxable: false, relaxed: false, via: 'list' },
  rows: [
    { actionClass: 'click', decision: 'allow', locked: false, ruleIds: ['default.ask_first.click'], reasonTpl: 'why.default.click', layer: 'default' },
    { actionClass: 'submit_form', decision: 'ask', locked: true, ruleIds: ['sensitive.banking'], reasonTpl: 'why.sensitive.banking', layer: 'sensitive' },
  ],
  savedRuleIds: [],
}

function mockIpc(answer: (name: string, payload: unknown) => unknown) {
  const invoke = vi.fn(async (name: string, payload?: unknown) => answer(name, payload))
  setIpcForTests({ invoke: invoke as never })
  return invoke
}

const setTab = (url: string) => act(() => appStore.set((s) => ({ ...s, pageContext: undefined, tabs: [{ tabId: 't1', profileId: 'p', url, title: 'x', visible: true, active: true }] as never })))

afterEach(() => {
  setIpcForTests(undefined)
})

describe('site posture chip (S2)', () => {
  it("shows the posture of the current tab’s site and opens its effective rules in one tap", async () => {
    const invoke = mockIpc((name) => (name === 'rules.explain' ? bank : { ok: true }))
    setTab('https://secure.chase.com/accounts')
    render(<SitePostureChip chatId="c1" />)
    const chip = await screen.findByTestId('site-posture')
    expect(chip).toHaveTextContent('secure.chase.com')
    expect(chip.querySelector('.au-item__value')).toHaveTextContent('Sensitive')
    expect(invoke).toHaveBeenCalledWith('rules.explain', { origin: 'https://secure.chase.com' })
    fireEvent.click(chip)
    await waitFor(() => expect(screen.getByTestId('site-posture-panel')).toBeInTheDocument())
    expect(screen.getByTestId('site-posture-pack').textContent).toContain('cannot be turned off')
    expect(screen.getByText('sensitive-site pack')).toBeInTheDocument()
  })

  it('nothing is shown for a non-web tab', () => {
    mockIpc(() => bank)
    setTab('chrome://settings')
    const { container } = render(<SitePostureChip chatId="c1" />)
    expect(container.textContent).toBe('')
  })
})

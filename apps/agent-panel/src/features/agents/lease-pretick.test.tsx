// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Q-SEC (product board #1): when the person's own message asks for an action or a file, or an action was refused under a read-only lease, the card
// starts with "Allow actions" TICKED (they still confirm). What the agent says it needs (wantsActions) never ticks it.
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { LeaseCard } from './LeaseCard'

describe('lease card: pre-ticked "Allow actions"', () => {
  const base = { client: 'Claude Code', pairingId: 'pair1', origins: ['https://shop.test'], pending: true }

  it('suggestActions (from the person\'s message or a refused action) starts ticked', () => {
    render(<LeaseCard {...base} wantsActions={false} suggestActions />)
    expect(screen.getByLabelText(/Allow actions/)).toBeChecked()
  })

  it('the agent asking to act alone still starts unticked', () => {
    render(<LeaseCard {...base} wantsActions />)
    expect(screen.getByLabelText(/Allow actions/)).not.toBeChecked()
  })
})

// R101 W-ACP: the access card is for OUTSIDE apps only (a person's own coding agent has none). It no longer starts with a blank site field and a greyed-out Allow:
// the site comes from what the agent asked for, "any site it asks for, ask me each time" is an option, and Allow is never disabled without saying why.
describe('lease card for an outside app', () => {
  it('with no site named: "any site it asks for" is on, Allow is enabled and says nothing is missing', () => {
    render(<LeaseCard client="Claude Code" pairingId="p1" origins={[]} wantsActions={false} pending />)
    expect(screen.getByLabelText(/Any site it asks for/)).toBeChecked()
    expect(screen.getByRole('button', { name: /^Allow for/ })).toBeEnabled()
    expect(screen.queryByTestId('lease-why')).toBeNull()
  })

  it('the site the agent asked for is prefilled and ticked; "any site" starts off', () => {
    render(<LeaseCard client="Claude Code" pairingId="p1" origins={['https://shop.test']} wantsActions={false} pending />)
    expect(screen.getByLabelText(/shop.test/)).toBeChecked()
    expect(screen.getByLabelText(/Any site it asks for/)).not.toBeChecked()
    expect(screen.getByRole('button', { name: /^Allow for/ })).toBeEnabled()
  })

  it('Allow is disabled ONLY when nothing is chosen, and then the card says what is missing', () => {
    render(<LeaseCard client="Claude Code" pairingId="p1" origins={['https://shop.test']} wantsActions={false} pending />)
    fireEvent.click(screen.getByLabelText(/shop.test/))
    const allow = screen.getByRole('button', { name: /^Allow for/ })
    expect(allow).toBeDisabled()
    expect(screen.getByTestId('lease-why')).toHaveTextContent(/Allow needs a site/)
    expect(allow).toHaveAttribute('aria-describedby', 'lease-why')
    fireEvent.click(screen.getByLabelText(/Any site it asks for/))
    expect(allow).toBeEnabled()
    expect(screen.queryByTestId('lease-why')).toBeNull()
  })

  it('one site asked about under an "ask me each time" permission is a short question, nothing to fill in', () => {
    render(<LeaseCard client="Claude Code" pairingId="p1" origins={['https://shop.test']} wantsActions={false} pending askSite="https://shop.test" />)
    expect(screen.getByTestId('lease-site-card')).toHaveTextContent(/wants to open shop.test/)
    expect(screen.getByRole('button', { name: /^Allow shop.test/ })).toBeEnabled()
    expect(screen.queryByLabelText(/Allow actions/)).toBeNull()
  })
})

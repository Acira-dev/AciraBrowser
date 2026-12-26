// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { VAULT_DISCLOSURE } from '../vault/model'
import { SafetySettings } from './SafetySettings'

describe('Settings > Safety', () => {
  it('says the test has not been run when main has no report, and still shows the vault disclosure', async () => {
    render(<SafetySettings />)
    expect(await screen.findByText(/has not been run on this build yet/i)).toBeTruthy()
    // V's disclosure: what the AI can learn about saved logins without a Windows Hello prompt (listing), what fill does, and that CVV is never stored.
    expect(screen.getByText(VAULT_DISCLOSURE.list)).toBeTruthy()
    expect(screen.getByText(VAULT_DISCLOSURE.fill)).toBeTruthy()
    expect(screen.getByText(VAULT_DISCLOSURE.cvv)).toBeTruthy()
  })
})

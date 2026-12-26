// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// LAND21: what the organisation fixed for the vault shows locked in Settings > Vault ("Set by your organisation"), and a held flow's question names the kind of value and both sites.
import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWhy } from '../../approvals/templates'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { CardGuardSettings } from './CardGuardSettings'
import { MailCodesSwitch } from './MailCodesSwitch'
import { MailLinksSwitch } from './MailLinksSwitch'

function install(saved: Record<string, unknown>, vaultRows: unknown) {
  const invoke = vi.fn(async (name: string, payload?: any) => {
    if (name === 'settings.get') return payload?.key ? (saved[payload.key] ?? null) : { ...saved }
    if (name === 'enterprise.status') return { managed: { locked: { vaultRows } } }
    return null
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
}
afterEach(() => setIpcForTests(undefined))

describe('Settings > Vault shows what the organisation fixed', () => {
  it('a managed OFF: the mail-codes and links switches show off, are disabled even though the person saved ON, and say who set it', async () => {
    install({ mailCodes: true, mailLinks: true }, { agent: null, mailCodes: false, links: false, cardLimitMinor: null })
    render(<><MailCodesSwitch /><MailLinksSwitch /></>)
    await waitFor(() => expect(screen.getByTestId('mail-codes-managed')).toBeTruthy())
    await waitFor(() => expect(screen.getByTestId('mail-links-managed')).toBeTruthy())
    const codes = (await screen.findByLabelText('Fill sign-in codes from my mail')) as HTMLInputElement
    const links = (await screen.findByLabelText('Open sign-in links from my mail')) as HTMLInputElement
    expect(codes.checked).toBe(false)
    expect(codes.disabled).toBe(true)
    expect(links.checked).toBe(false)
    expect(links.disabled).toBe(true)
  })
  it('nothing fixed: the person\'s own switch stays usable and no "set by" line shows', async () => {
    install({ mailCodes: true }, { agent: null, mailCodes: null, links: null, cardLimitMinor: null })
    render(<MailCodesSwitch />)
    const codes = (await screen.findByLabelText('Fill sign-in codes from my mail')) as HTMLInputElement
    await waitFor(() => expect(codes).toBeEnabled())
    expect(codes.checked).toBe(true)
    expect(screen.queryByTestId('mail-codes-managed')).toBeNull()
  })
  it('a managed card limit is shown as a locked line with the amount', async () => {
    install({}, { agent: null, mailCodes: null, links: null, cardLimitMinor: 5000 })
    render(<CardGuardSettings />)
    const row = await screen.findByTestId('card-guard-managed')
    expect(row.textContent).toContain('50')
    expect(row.textContent).toContain('Set by your organization')
  })
})

describe('the question of a held flow', () => {
  it('names the kind of value and both sites when the engine sent them; the generic sentence otherwise', () => {
    const named = renderWhy({ whyTpl: 'why.other_site_value', actionClass: 'input_text', values: { maskKind: 'ibans', maskFrom: 'bank.example', maskTo: 'shop.test' } })
    expect(named).toContain('bank.example')
    expect(named).toContain('shop.test')
    expect(named).toContain('Bank account numbers (IBAN)')
    const plain = renderWhy({ whyTpl: 'why.other_site_value', actionClass: 'input_text', values: {} })
    expect(plain).toContain('a value from another site')
    expect(renderWhy({ whyTpl: 'why.other_site_value', actionClass: 'input_text', values: { maskKind: 'weird', maskFrom: 'a.test', maskTo: 'b.test' } })).toContain('a value from another site')
  })
})

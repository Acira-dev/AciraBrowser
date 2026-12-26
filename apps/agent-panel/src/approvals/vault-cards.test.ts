// SPDX-License-Identifier: AGPL-3.0-only
// The chat cards of the vault: which login (and which password manager) is about to be filled, the security-code request, and the dedicated "Save to your Acira vault" card.
import { describe, expect, it } from 'vitest'
import { renderApproval } from './templates'

const base = { tpl: 'approval.generic', origin: 'https://login.example.test' }

describe('vault approval cards', () => {
  it('a saved login card names the masked login and where it lives; a 2FA card says it is a code', () => {
    expect(renderApproval({ ...base, actionClass: 'credential_fill', values: { label: 'ran...@gmail.com on login.example.test (1Password)' } }).summary).toBe('Fill your saved login: ran...@gmail.com on login.example.test (1Password)')
    expect(renderApproval({ ...base, actionClass: 'credential_fill', values: { label: '2FA code for ran...@gmail.com on login.example.test', vaultPart: 'totp' } }).summary).toBe('Type the 2FA code for ran...@gmail.com on login.example.test')
    expect(renderApproval({ ...base, actionClass: 'credential_fill', values: {} }).summary).toBe('Fill your saved login on login.example.test')
  })

  it('the page field name never replaces the masked login on the card (the runtime sends both: name "Password", label "car...@x on site (from 1Password)")', () => {
    const card = renderApproval({ ...base, actionClass: 'credential_fill', values: { name: 'Password', role: 'textbox', label: 'car...@example.test on login.example.test (from 1Password)' } })
    expect(card.summary).toBe('Fill your saved login: car...@example.test on login.example.test (from 1Password)')
    // no vault label: the field name is still what the card falls back to
    expect(renderApproval({ ...base, actionClass: 'credential_fill', values: { name: 'Password', label: 'Password' } }).summary).toBe('Fill your saved login: Password')
  })

  it('the security-code request is a card question with the exact host', () => {
    const card = renderApproval({ tpl: 'approval.generic', origin: 'https://checkout.shop.com', actionClass: 'card_fill', values: { label: 'the security code for your card on checkout.shop.com', vaultPart: 'csc' } })
    expect(card.summary).toBe('Ask you to type the security code for your card on checkout.shop.com')
  })

  it('the Save card: "Save the new password for shop.example as ra...@x to Passwords & cards?", and a REPLACE is said plainly', () => {
    const save = renderApproval({ tpl: 'approval.generic', origin: 'https://shop.example', actionClass: 'account_change', values: { label: 'Save the new password for shop.example as ra...@x', vaultPart: 'save' } })
    expect(save.summary).toBe('Save the new password for shop.example as ra...@x to Passwords & cards?')
    const replace = renderApproval({ tpl: 'approval.generic', origin: 'https://shop.example', actionClass: 'account_change', values: { label: 'This will REPLACE your saved password for ra...@x on shop.example', vaultPart: 'save' } })
    expect(replace.summary).toBe('This will REPLACE your saved password for ra...@x on shop.example. Save the new password in Passwords & cards?')
    // an ordinary account change is untouched
    expect(renderApproval({ ...base, actionClass: 'account_change', values: {} }).summary).toContain('changes your account settings')
  })
})

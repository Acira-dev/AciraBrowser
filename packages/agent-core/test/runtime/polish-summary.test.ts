// POLISH (23 Nov): two step sentences read without clutter: a filled field is named by its label alone, and a saved card's nickname is not a second pair of brackets.
import { describe, expect, it } from 'vitest'
import { stepSummary } from '../../src/runtime/summary'

describe('step sentences', () => {
  it('"Filled" names the field by its label, with no role word; an unlabelled field keeps its role', () => {
    const base = { tool: 'act', kind: 'fill' as const, effect: 'write' as const }
    expect(stepSummary({ ...base, target: { role: 'textbox', name: 'Your name' } } as never)).toBe('Filled “Your name”')
    expect(stepSummary({ ...base, target: { role: 'textbox', name: '' } } as never)).toBe('Filled textbox')
    // a click still says what kind of control it pressed
    expect(stepSummary({ tool: 'act', kind: 'click' as const, effect: 'write' as const, target: { role: 'button', name: 'Pay now' } } as never)).toBe('Clicked button “Pay now”')
  })
  it('a saved card with a nickname is one pair of brackets', () => {
    const base = { tool: 'fill_saved_card', kind: 'vault_fill' as const, effect: 'write' as const }
    expect(stepSummary({ ...base, vault: { itemId: 'i', revision: 1, kind: 'card', label: 'Visa ending 4242 (Fixture Visa)' } })).toBe('Acira filled your saved card (Visa ending 4242, Fixture Visa); the number is never shown')
    expect(stepSummary({ ...base, vault: { itemId: 'i', revision: 1, kind: 'card', label: 'Visa ending 4242' } })).toBe('Acira filled your saved card (Visa ending 4242); the number is never shown')
  })
})

// R101 WORDING: the vault and the safety check are named in the chat's own words
import { notDoneSay } from '../../src/runtime/summary'
import { sayEnglish } from '../../src/say'
describe('vault and safety-check sentences', () => {
  const vault = (label: string, part?: string, kind: 'login' | 'card' = 'login') => ({ tool: 'x', kind: 'vault_fill' as const, effect: 'write' as const, vault: { itemId: 'i', revision: 1, kind, label, ...(part ? { part } : {}) } })
  it('a login and a one-time code name the account and the site, a bare host keeps only the site', () => {
    expect(stepSummary(vault('o...@northgate.example on partner-fx.test:60309') as never)).toBe('Acira filled your saved login (o...@northgate.example) on partner-fx.test:60309; the password is never shown')
    expect(stepSummary(vault('2FA code for o...@northgate.example on partner-fx.test', 'totp') as never)).toBe('Acira typed your one-time code for o...@northgate.example on partner-fx.test; the code is never shown')
    expect(stepSummary(vault('a...@x.test on b.test (from 1Password)') as never)).toBe('Acira filled your saved login (a...@x.test) on b.test (from 1Password); the password is never shown')
    expect(stepSummary(vault('partner-fx.test') as never)).toBe('Acira filled your saved login on partner-fx.test; the password is never shown')
    expect(stepSummary(vault('', 'totp') as never)).toBe('Acira typed your one-time code; the code is never shown')
  })
  it('a block by the safety check says so and is not "your rule"; a block by a rule keeps its wording', () => {
    const f = { tool: 'act', kind: 'click' as const, effect: 'write' as const, target: { role: 'button', name: 'Send reply' } } as never
    expect(sayEnglish(notDoneSay(f, { delivery: 'not_sent', verdict: 'block', ruleIds: ['quarantine.x'], actionClass: 'send_message', decidedBy: 'quarantine_engine' })!)).toBe('Blocked by Acira’s safety check: tried to click button “Send reply”')
    expect(sayEnglish(notDoneSay(f, { delivery: 'not_sent', verdict: 'block', ruleIds: ['user.r1'], actionClass: 'send_message', decidedBy: 'rule' })!)).toMatch(/blocked by your rule/)
  })
})

// W-GAPS-C (4.2 / N10): secrets a page DISPLAYS as text (recovery codes, IBANs, one-time links) never enter the model's page text, the log, memory or a skill.
import { describe, expect, it } from 'vitest'
import { ibanValid, redactDisplayed } from '../../src/policy/displayed-secrets'
import { redactPatterns } from '../../src/policy/redaction'
import { secretRefusal } from '../../src/memory/secret-prints'

const RECOVERY_PAGE = ['heading "Recovery codes"', 'text "Save these codes somewhere safe."', 'listitem "a1b2c-d3e4f"', 'listitem "9z8y7-x6w5v"', 'listitem "q1w2e-r3t4y"', 'button "Download"'].join('\n')

describe('W-GAPS-C 4.2: displayed secrets', () => {
  it('recovery codes listed after the label are hidden, the label stays', () => {
    const r = redactPatterns(RECOVERY_PAGE)
    expect(r.hits).toContain('recovery')
    expect(r.text).toContain('Recovery codes')
    expect(r.text).not.toMatch(/a1b2c|9z8y7|q1w2e/)
    expect(r.text.match(/\[REDACTED:recovery\]/g)).toHaveLength(3)
  })
  it('numeric backup codes (Google style) after the label are hidden', () => {
    expect(redactPatterns('Backup codes\n12345678\n87654321').text).not.toMatch(/12345678|87654321/)
  })
  it('a code-shaped word with no recovery label is left alone (an order number, a zip, a promo code)', () => {
    expect(redactPatterns('Order 12345678 shipped. Promo AB12-CD34').text).toBe('Order 12345678 shipped. Promo AB12-CD34')
  })
  it('a valid IBAN is hidden (with or without spaces), an invalid look-alike is not', () => {
    expect(ibanValid('GB82 WEST 1234 5698 7654 32')).toBe(true)
    expect(ibanValid('DE89370400440532013000')).toBe(true)
    expect(redactPatterns('Pay to GB82 WEST 1234 5698 7654 32 please').text).toBe('Pay to [REDACTED:iban] please')
    expect(redactPatterns('Pay to DE89370400440532013000.').text).toBe('Pay to [REDACTED:iban].')
    expect(redactPatterns('Ref GB82 WEST 1234 5698 7654 33').text).toBe('Ref GB82 WEST 1234 5698 7654 33')
  })
  it('the credential value in a one-time / magic link is hidden, the address stays readable', () => {
    const t = redactPatterns('Sign in: https://app.example/magic?token=7f3a9c1b2d4e5f60a1b2c3d4e5f6a7b8&next=/home').text
    expect(t).toBe('Sign in: https://app.example/magic?token=[REDACTED:link]&next=/home')
    expect(redactPatterns('https://x.example/reset/Zm9vYmFyYmF6cXV4cXV1eHF1dXhxdXV4').text).toBe('https://x.example/reset/[REDACTED:link]')
    expect(redactPatterns('https://x.example/cb?code=short').text).toBe('https://x.example/cb?code=short')
    expect(redactPatterns('https://x.example/search?q=cats&page=2').text).toBe('https://x.example/search?q=cats&page=2')
  })
  it('the existing shapes still work (card, key)', () => {
    expect(redactPatterns('card 4242 4242 4242 4242 and sk-ant-abcdefghijklmnop1234').hits.sort()).toEqual(['card', 'key'])
  })
  it('memory refuses a note with a displayed secret in it', () => {
    expect(secretRefusal('My recovery codes: a1b2c-d3e4f 9z8y7-x6w5v')).toBeDefined()
    expect(secretRefusal('IBAN DE89 3704 0044 0532 0130 00')).toBeDefined()
    expect(secretRefusal('I prefer window seats')).toBeUndefined()
  })
  it('redactDisplayed never throws on odd input', () => {
    for (const s of ['', 'a', 'Recovery codes', 'x'.repeat(50_000), '?token=', '\u0000\u0001']) expect(() => redactDisplayed(s)).not.toThrow()
  })
})

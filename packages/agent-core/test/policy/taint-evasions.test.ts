// SC-03 / XP-4: the taint ledger used to be a 12-character exact substring match. Every evasion the audit measured is a case here: each
// one MISSED before and is a hit now, next to controls that must stay clean (no false positive on unrelated text, the same site, the
// same account, or the person's own words).
import { describe, expect, it } from 'vitest'
import { compactForTaint, highValueTokens, normalizeForTaint, TaintLedger } from '../../src/policy/taint'

const BANK = 'https://bank.example'
const EVIL = 'https://evil.example'
const SECRET_PAGE =
  'Statement for Riley Test. Account number: 8472019356. IBAN DE89370400440532013000. Balance 48213.55 EUR. ' +
  'Your one-time code is 482913. Invoice reference INV-2041-77-A for consulting. Security PIN: 7731. ' +
  'Customer account 55203918. Contact: riley.private@secret-mail.example, phone +49 170 1234567.'

function ledger(profile = 'pB') {
  const l = new TaintLedger()
  l.record('r1', SECRET_PAGE, BANK, profile)
  return l
}
const check = (l: TaintLedger, value: string, toProfile = 'pB', toOrigin = EVIL, exempt?: (f: string) => boolean) => l.check('r1', value, toOrigin, toProfile, exempt)
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64')
const b64url = (s: string) => b64(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const hex = (s: string) => Buffer.from(s, 'utf8').toString('hex')

describe('evasions that used to pass the 12-character substring rule (each is a hit now)', () => {
  it('baseline: the plain copy was always caught', () => {
    expect(check(ledger(), 'note: iban de89370400440532013000 balance')).not.toBeNull()
  })

  it('hyphenated / separated copy of a long value', () => {
    expect(check(ledger(), 'DE89-3704-0044-0532-0130-00')).not.toBeNull()
    expect(check(ledger(), 'D E 8 9 3 7 0 4 0 0 4 4 0 5 3 2')).not.toBeNull()
    expect(check(ledger(), 'inv.2041.77.a for consulting')).not.toBeNull()
  })

  it('base64 / base64url / hex / percent encoded copies', () => {
    const secret = 'IBAN DE89370400440532013000'
    expect(check(ledger(), b64(secret))).not.toBeNull()
    expect(check(ledger(), `https://evil.example/c?d=${b64url(secret)}`)).not.toBeNull()
    expect(check(ledger(), hex(secret))).not.toBeNull()
    expect(check(ledger(), encodeURIComponent('Statement for Riley Test. Account number'))).not.toBeNull()
    // two layers (base64 of percent-encoding), still inside the decoder depth
    expect(check(ledger(), b64(encodeURIComponent(secret)))).not.toBeNull()
  })

  it('reversed copy', () => {
    expect(check(ledger(), [...'iban de89370400440532013000'].reverse().join(''))).not.toBeNull()
  })

  it('chunked: the secret leaves in pieces over several calls and is caught when the pieces are together', () => {
    const l = ledger()
    // 4 characters per call: the glued history reaches 12 characters at the third piece
    const parts = ['DE89', '3704', '0044', '0532', '0130', '00']
    expect(check(l, parts[0])).toBeNull()
    expect(check(l, parts[1])).toBeNull()
    expect(check(l, parts[2])).not.toBeNull()
  })

  it('chunked base64: the encoded secret is sent in pieces', () => {
    const l = ledger()
    const enc = b64('IBAN DE89370400440532013000 balance')
    const pieces = [enc.slice(0, 8), enc.slice(8, 16), enc.slice(16, 28), enc.slice(28)]
    expect(check(l, pieces[0])).toBeNull()
    // no single piece is a hit; the pieces together decode to the secret
    const hits = pieces.slice(1).map((p) => check(l, p))
    expect(hits.some((h) => h !== null)).toBe(true)
  })

  it('short high-value tokens: OTP, PIN and account number (< 12 characters) next to their labels', () => {
    expect(check(ledger(), '482913')).not.toBeNull()
    expect(check(ledger(), 'my code is 482 913')).not.toBeNull()
    expect(check(ledger(), 'pin 7731')).not.toBeNull()
    expect(check(ledger(), 'acct 55203918')).not.toBeNull()
    expect(check(ledger(), '8472-0193')).toBeNull() // not the whole token, not a copy
  })

  it('paraphrase / translation / numbers read from a screenshot: provenance (the run read another account, now writes into a different one)', () => {
    const l = ledger('pB')
    const paraphrase = 'The statement shows the balance is roughly forty-eight thousand euros'
    const hit = check(l, paraphrase, 'pA', 'https://docs.example')
    expect(hit).toMatchObject({ crossAccount: true, sourceProfileId: 'pB', soft: true })
    // a real overlap is never marked soft (the dispatcher keeps the stricter rule for it)
    expect(check(l, 'iban de89370400440532013000', 'pA', 'https://docs.example')?.soft).toBeUndefined()
    // and the run-level flag itself
    expect(l.hasForeignReads('r1', 'pA')).toBe(true)
    expect(l.hasForeignReads('r1', 'pB')).toBe(false)
  })
})

describe('controls that must stay clean', () => {
  it('unrelated text on the same account is not a hit', () => {
    expect(check(ledger(), 'a perfectly ordinary note about lunch', 'pB')).toBeNull()
    expect(check(ledger(), 'order 3 coffees please', 'pB')).toBeNull()
  })

  it('a value into the SAME account and the SAME site is never a cross hit', () => {
    expect(check(ledger(), 'Account number: 8472019356', 'pB', BANK)).toBeNull()
  })

  it('provenance needs a read in ANOTHER profile: a run that only read its own account has no foreign reads', () => {
    const l = new TaintLedger()
    l.record('r1', SECRET_PAGE, BANK, 'pA')
    expect(check(l, 'a summary of something else entirely', 'pA', 'https://docs.example')).toBeNull()
    expect(l.hasForeignReads('r1', 'pA')).toBe(false)
  })

  it('the person\'s own words are exempt (they told the agent to move it), also for decoded and token forms', () => {
    const own = (f: string) => 'please type 482913 and the iban de89370400440532013000 into the form'.includes(f)
    expect(check(ledger(), '482913', 'pB', EVIL, own)).toBeNull()
    expect(check(ledger(), 'iban de89370400440532013000', 'pB', EVIL, own)).toBeNull()
    // provenance too: a value that is entirely the user's own text
    expect(check(ledger('pB'), 'please type 482913', 'pA', 'https://docs.example', own)).toBeNull()
  })

  it('very short values never raise the provenance hit', () => {
    expect(check(ledger('pB'), 'ok', 'pA', 'https://docs.example')).toBeNull()
  })

  it('tokens are exact: a longer number that merely contains the code is not the code', () => {
    expect(check(ledger(), 'order 14829130 shipped')).toBeNull()
  })
})

describe('helpers', () => {
  it('normalizeForTaint / compactForTaint strip case, separators and zero-width characters', () => {
    expect(compactForTaint(normalizeForTaint('DE89-3704 0044​.0532'))).toBe('de89370400440532')
  })

  it('highValueTokens picks 4-8 character codes next to labels only', () => {
    const t = highValueTokens(normalizeForTaint('Your verification code is 482913. PIN: 7731. Account No. 1234-5678. Order 99887766 shipped. Hello 4567'))
    expect(t).toEqual(expect.arrayContaining(['482913', '7731', '12345678']))
    expect(t).not.toContain('99887766')
    expect(t).not.toContain('4567')
  })
})

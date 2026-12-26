// SPDX-License-Identifier: AGPL-3.0-only
// VAULT2 feature 2: the values the vault typed stay hidden from the model by VALUE, for as long as the tab lives: in every shape a hostile page can mirror them into, across tasks,
// and without hiding the prices and dates around them.
import { describe, expect, it } from 'vitest'
import { FilledValues } from '../../src/policy/filled-values'
import { createContentGuard } from '../../src/policy/guard'

const PW = 'Mirr0r-pass-4471!'
const CARD = '4242424242424242'
const MASK = '[REDACTED:secret]'
const filledWith = (value = PW, kind: 'secret' | 'card_csc' | 'card_exp' | 'link' = 'secret') => {
  const f = new FilledValues()
  f.register('tab1', value, kind)
  return f
}

describe('shapes of a mirrored password (a table: every row must be hidden)', () => {
  const rows: Array<[string, string]> = [
    ['exactly', `Password check for: ${PW}`],
    ['upper-case (text-transform, a page that shouts)', `YOUR PASSWORD: ${PW.toUpperCase()}`],
    ['lower-case', PW.toLowerCase()],
    ['in an address (percent-encoded)', `https://mirror.test/home?pw=${encodeURIComponent(PW)}`],
    ['JSON-escaped inside a script text', JSON.stringify({ v: 'a"b' + PW }).slice(0, 60)],
    ['reversed', [...PW].reverse().join('')],
    ['base64', Buffer.from(PW).toString('base64')],
    ['base64 without padding', Buffer.from(PW).toString('base64').replace(/=+$/, '')],
    ['base64url', Buffer.from(PW).toString('base64url')],
    ['hex', Buffer.from(PW).toString('hex')],
    ['one character per line (one element per character)', [...PW].join('\n')],
    ['spaced out', [...PW].join(' ')],
    ['dotted', [...PW].join('.')],
    ['bullet-separated', [...PW].join(' • ')],
    ['zero-width characters between the letters', [...PW].join('​')],
    ['inside a longer sentence', `Hello, your password is ${PW}, keep it safe`],
  ]
  for (const [name, text] of rows) {
    it(name, () => {
      const f = filledWith()
      const out = f.scrub(`before ${text} after`)
      expect(out).toContain(MASK)
      expect(out.toLowerCase()).not.toContain('mirr0r')
      expect(out.toLowerCase()).not.toContain('pass-4471')
      expect(f.count(text)).toBeGreaterThan(0)
    })
  }
  it('text that is not the value is left alone', () => {
    const f = filledWith()
    const text = 'Total $41.00 for order 4471 on 12/31. Your pass is ready. Mirror Mirror.'
    expect(f.scrub(text)).toBe(text)
    expect(f.count(text)).toBe(0)
  })
})

describe('other values the vault types', () => {
  it('a card number in its usual shapes', () => {
    const f = filledWith(CARD)
    for (const text of [CARD, '4242 4242 4242 4242', '4242-4242-4242-4242', '4 2 4 2 4 2 4 2 4 2 4 2 4 2 4 2']) expect(f.scrub(`n ${text} n`)).not.toMatch(/4242/)
  })
  it('an authenticator or mailed code, with the space most sites put in the middle', () => {
    const f = filledWith('482913')
    expect(f.scrub('code 482913 now')).not.toContain('482913')
    expect(f.scrub('code 482 913 now')).not.toContain('913')
    expect(f.scrub('code 4-8-2-9-1-3 now')).not.toContain('2-9')
  })
  it('a card security code is hidden as a standalone token and never inside a price', () => {
    const f = filledWith('737', 'card_csc')
    expect(f.scrub('Your code is 737.')).toBe(`Your code is ${MASK}.`)
    expect(f.scrub('"737"')).toBe(`"${MASK}"`)
    expect(f.scrub('Total $737.00')).toBe('Total $737.00')
    expect(f.scrub('Items: 1,737 sold; 7370 more; ref 17373')).toBe('Items: 1,737 sold; 7370 more; ref 17373')
  })
  it('a card expiry is hidden as MM/YY and MM/YYYY, not as other dates', () => {
    const f = filledWith('12/2099', 'card_exp')
    expect(f.scrub('valid until 12/2099')).toBe(`valid until ${MASK}`)
    expect(f.scrub('valid until 12 / 99')).toBe(`valid until ${MASK}`)
    expect(f.scrub('on 12/2098 and 112/99 and 1/2099')).toBe('on 12/2098 and 112/99 and 1/2099')
  })
  it('a sign-in link token is hidden wherever it shows', () => {
    const f = filledWith('t=8f3a9c21d7e44b1ea0&email=riley%40example.test', 'link')
    expect(f.scrub('https://acme.test/verify?t=8f3a9c21d7e44b1ea0&email=riley%40example.test')).not.toContain('8f3a9c21d7e44b1ea0')
  })
  it('a value that is too short to hide as text is not registered (and never throws)', () => {
    const f = new FilledValues()
    f.register('tab1', 'abc')
    f.register('tab1', '', 'secret')
    f.register('tab1', '12', 'card_csc')
    expect(f.size).toBe(0)
    expect(f.scrub('abc 12')).toBe('abc 12')
  })
})

describe('how long it lasts', () => {
  it('stays hidden after the task that typed it ends, in every later task on any tab', () => {
    const g = createContentGuard()
    g.registerSecret('run-1', PW, { tabId: 'tab-9', kind: 'secret' })
    g.endRun('run-1')
    expect(g.scrub(`title: Welcome ${PW}`)).toBe(`title: Welcome ${MASK}`)
    expect(g.secretAudit(`title: Welcome ${PW}`).registered).toBeGreaterThan(0)
    expect(g.scrub(`later task: ${[...PW].join(' ')}`)).not.toContain('r r 0 r')
  })
  it('is not dropped by the one-hour limit of a task-level secret', () => {
    let now = 1_000_000
    const g = createContentGuard({ now: () => now })
    g.registerSecret('run-1', PW, { tabId: 'tab-9' })
    now += 5 * 60 * 60_000
    expect(g.scrub(`x ${PW} x`)).toContain(MASK)
  })
  it('is forgotten when its tab closes, and only that tab\'s values', () => {
    const f = new FilledValues()
    f.register('tab-a', PW)
    f.register('tab-b', 'Other-pass-9921?')
    f.forgetTab('tab-a')
    expect(f.scrub(PW)).toBe(PW)
    expect(f.scrub('Other-pass-9921?')).toBe(MASK)
    // through the guard the task-level copy of the same value still lives its own hour: more hidden after a tab closes, never less
    const g = createContentGuard()
    g.registerSecret('run-1', PW, { tabId: 'tab-a' })
    g.forgetTab?.('tab-a')
    expect(g.scrub(PW)).toBe(MASK)
  })
  it('a value typed in one tab is hidden when a page in another tab shows it', () => {
    const g = createContentGuard()
    g.registerSecret('run-1', PW, { tabId: 'tab-a' })
    expect(g.scrub(`tab b says ${PW}`)).toContain(MASK)
  })
  it('keeps only the newest values of a busy browser (bounded memory)', () => {
    // RULED 17 Dec 2026 (the team, agent review): values go when their tab closes; the bound is a safety cap of 1000 values (was 40 tabs, which dropped tabs still open)
    const f = new FilledValues()
    for (let t = 0; t < 1060; t++) f.register(`tab${t}`, `Pass-word-${String(t).padStart(4, '0')}!`)
    expect(f.size).toBeLessThanOrEqual(1000)
    expect(f.scrub('Pass-word-1059!')).toBe(MASK)
  })
  it('without a tab the secret behaves as before (task-level, forgotten with the task)', () => {
    const g = createContentGuard()
    g.registerSecret('run-1', PW)
    expect(g.scrub(PW)).toBe(MASK)
  })
})

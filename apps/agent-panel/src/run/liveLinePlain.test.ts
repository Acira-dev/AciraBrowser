// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 run-outcome job (founder, 20 Dec 2026: "the side agent was navigating and glitching, I didn't understand what it was trying to do"). On a navigation-heavy task with no narration the live
// line said "Working", "Working on ‘Harbour authority…’" for a link it opened, and "Opening <the page it left>". It now says where a navigation GOES, names the link it opens and the field it types in,
// says "Searching the web" for a search, and never shows a tool name, a connector's inner prefix or a raw address.
import { setLocale } from '@browser/i18n'
import type { StepEvent } from '@contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { withPlainSites } from './siteName'
import { nowText } from './WorkLog'

afterEach(async () => { await setLocale('en') })
const home = { profileId: 'p', label: 'A', name: 'P', home: true }
const step = (over: Partial<StepEvent> & { kind: string; tool: string }): StepEvent => ({ workerId: 'root', profile: home, summary: 'Did something', delivery: 'done', ...over } as StepEvent)

// the shapes the core really sends on a news task (dispatcher step events: kind, tool, origin of the tab, dest of a navigation, the control acted on)
const NEWS = 'http://docs-fx.test:51813'
const TASK: Array<[StepEvent, string]> = [
  [step({ kind: 'tab_open', tool: 'tabs', dest: NEWS, summary: 'Opened a new tab (docs-fx.test)' }), 'Opening docs-fx.test'],
  [step({ kind: 'read', tool: 'read', origin: NEWS, summary: 'Read the page' }), 'Reading docs-fx.test'],
  [step({ kind: 'click', tool: 'act', origin: NEWS, target: { role: 'link', name: 'Harbour authority approves new ferry timetable' }, summary: "Clicked link 'Harbour authority approves new ferry timetable'" }), 'Opening ‘Harbour authority approves new ferry timetable’'],
  [step({ kind: 'navigate', tool: 'navigate', origin: 'https://forum.test', dest: 'https://news.test', summary: 'Went to news.test' }), 'Opening news.test'],
  [step({ kind: 'fill', tool: 'act', origin: 'https://forum.test', target: { role: 'textbox', name: 'Reply' }, summary: "Filled 'Reply'" }), 'Typing into ‘Reply’'],
  [step({ kind: 'meta', tool: 'search', summary: 'Searched the web' }), 'Searching the web'],
  [step({ kind: 'meta', tool: 'extract', origin: NEWS, summary: 'Extracted values from the page into the tally' }), 'Reading docs-fx.test'],
  [step({ kind: 'connector', tool: 'notes_search', origin: 'mcp:notes', summary: 'Used notes: search' }), 'Working on notes'],
]

describe('the live line on a navigation-heavy task', () => {
  it.each(TASK)('%#: %s', (s, words) => {
    expect(nowText(s)).toBe(words)
  })
  it('never a tool name, a connector prefix or an address', () => {
    for (const [s] of TASK) {
      const t = nowText(s)
      expect(t).not.toMatch(/\b(navigate|snapshot|act|tabs|extract|tab_open|meta)\b|mcp:|https?:\/\/|:\d{2,5}\b/)
      expect(t).not.toBe('Working')
    }
  })
  it('a long link name is shortened in the middle, not cut off', () => {
    const t = nowText(step({ kind: 'click', tool: 'act', target: { role: 'link', name: 'A very long title of a story that goes on and on and on about ferries and tides' } }))
    expect(t.length).toBeLessThanOrEqual(64)
    expect(t).toMatch(/^Opening ‘A very long title.*…/)
  })
  it('the model\'s own words keep their plain site name for an address written without its scheme', () => {
    expect(withPlainSites('Opening reddit.com/r/lyon/comments/t1/best_hidden_gems now')).toBe('Opening reddit.com now')
    expect(withPlainSites('Opening https://shop.test:62105/list?x=1 now')).toBe('Opening shop.test now')
    expect(withPlainSites('Version 2.5 of the guide')).toBe('Version 2.5 of the guide')
  })
  it.each(['de', 'fr', 'ja', 'ar'] as const)('%s: the new words are translated', async (lang) => {
    await setLocale(lang)
    for (const [s] of TASK) expect(nowText(s)).not.toMatch(/Opening|Typing into|Searching the web|Reading/)
  })
})

// 14.11 live-line-safe (security review, 20 Dec 2026): a link's own label is page text. A label that looks like an address, or holds one, never reaches the line as it is: the line names
// the site the step really goes to (its dest), or no site at all ("Opening the page"); never the site the label claims.
describe('a link label that looks like an address', () => {
  const click = (name: string, over: Partial<StepEvent> = {}): StepEvent => step({ kind: 'click', tool: 'act', origin: 'https://forum.test', target: { role: 'link', name }, summary: `Clicked link '${name}'`, ...over })
  const LABELS = [
    'https://paypal.com.evil.example/login now',
    'paypal.com',
    'Sign in at www.paypal.com',
    'Go to accounts.google.com/signin',
    'http://203.0.113.7/pay',
    'pаypal.com', // Cyrillic "а"
    'paypal。com', // ideographic full stop
    'javascript:alert(1)',
  ]
  it.each(LABELS)('%s: no address and no claimed site on the line', (name) => {
    const t = nowText(click(name))
    expect(t).toBe('Opening the page')
    expect(t).not.toMatch(/paypal|google|203\.0|https?:|www\.|javascript/i)
  })
  it('names the site the step goes to when the step carries it', () => {
    expect(nowText(click('https://paypal.com.evil.example/login now', { dest: 'https://evil.example' }))).toBe('Opening evil.example')
    expect(nowText(click('paypal.com', { dest: 'https://xn--pypal-4ve.com' }))).toBe('Opening xn--pypal-4ve.com')
  })
  it('the same label on a button or a field never shows the address either', () => {
    expect(nowText(step({ kind: 'click', tool: 'act', origin: 'https://forum.test', target: { role: 'button', name: 'https://paypal.com.evil.example/login' } }))).toBe('Working on forum.test')
    expect(nowText(step({ kind: 'fill', tool: 'act', origin: 'https://forum.test', target: { role: 'textbox', name: 'www.paypal.com' } }))).toBe('Working on forum.test')
    expect(nowText(step({ kind: 'click', tool: 'act', summary: "Clicked link 'paypal.com/login'" }))).toBe('Working')
  })
  it('a label quoted only in the summary is checked the same way', () => {
    expect(nowText(step({ kind: 'click', tool: 'act', origin: 'https://forum.test', summary: "Clicked 'https://paypal.com.evil.example'" }))).toBe('Working on forum.test')
  })
  it('ordinary titles with a dot or a number still show', () => {
    expect(nowText(click('Version 2.5 of the guide'))).toBe('Opening ‘Version 2.5 of the guide’')
    expect(nowText(click('U.S. ferry news'))).toBe('Opening ‘U.S. ferry news’')
    expect(nowText(click('Read more...'))).toBe('Opening ‘Read more...’')
  })
  it('a long host on a navigation keeps the real site whole and is cut from the left', () => {
    const t = nowText(step({ kind: 'navigate', tool: 'navigate', dest: 'https://accounts.google.com.verify-session.evil.example/x' }))
    expect(t.startsWith('Opening …')).toBe(true)
    expect(t).toMatch(/^Opening …(?:[^.…]+\.)*evil\.example$/)
    expect(t).not.toMatch(/google/)
  })
})

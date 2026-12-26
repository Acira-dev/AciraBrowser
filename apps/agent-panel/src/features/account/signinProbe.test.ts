// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// GH2: the in-tab probe (desktop/agent/signin-probe.cjs) against real DOM trees (jsdom): which pages still wait for the person and which are finished with them. jsdom has no layout, so visibility is the
// test's own function (display none / hidden attribute); the engine's checkVisibility does that job in the browser.
import { createRequire } from 'node:module'
import { beforeEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { probe, PROBE_SOURCE, readAnswer } = require('../../../../../desktop/agent/signin-probe.cjs') as {
  probe: (o?: Record<string, unknown>) => { needsPerson: boolean; quietMs: number; ready: boolean }
  PROBE_SOURCE: string
  readAnswer: (v: unknown) => { needsPerson: boolean; quietMs: number; ready: boolean } | null
}

// GH3: the document the probe reads is in front and has focus unless a row says otherwise
const FOCUSED = { hasFocus: () => true, visibilityState: 'visible' }
const hidden = (el: Element) => { for (let e: Element | null = el; e; e = e.parentElement) { if (e.hasAttribute('hidden') || (e as HTMLElement).style.display === 'none') return false } return true }
let t = 1_000_000
const run = (html: string, extra: Record<string, unknown> = {}) => {
  document.body.innerHTML = html
  return probe({ document, win: {}, isVisible: hidden, now: () => t, origin: 'https://provider.example', ...FOCUSED, ...extra })
}
beforeEach(() => { document.body.innerHTML = ''; t = 1_000_000 })

describe('GH2: pages that still wait for the person', () => {
  it('a code field (one-time-code, or a short numeric field) waits', () => {
    expect(run('<form method="post"><input type="text" autocomplete="one-time-code" name="otp"><button>Verify</button></form>').needsPerson).toBe(true)
    expect(run('<form method="post"><input inputmode="numeric" maxlength="6" name="c"><button>Verify</button></form>').needsPerson).toBe(true)
    expect(run('<input type="tel" maxlength="8" pattern="[0-9]*">').needsPerson).toBe(true)
  })

  it('a password field waits, in a form or not', () => {
    expect(run('<form method="post"><input type="password"></form>').needsPerson).toBe(true)
    expect(run('<div><input type="password"></div>').needsPerson).toBe(true)
  })

  it('a text field in a POST form with a submit control waits (a "confirm your recovery e-mail" step)', () => {
    expect(run('<form method="post" action="/confirm"><input type="email" name="e"><button type="submit">Confirm</button></form>').needsPerson).toBe(true)
  })

  it('a hosted step in a visible cross-origin frame waits; a small or same-origin frame does not', () => {
    const big = (src: string) => `<iframe src="${src}"></iframe>`
    const sized = (html: string) => { document.body.innerHTML = html; for (const f of Array.from(document.querySelectorAll('iframe'))) f.getBoundingClientRect = () => ({ width: 300, height: 220 }) as DOMRect; return probe({ document, win: {}, isVisible: hidden, now: () => t, origin: 'https://provider.example', ...FOCUSED }) }
    expect(sized(big('https://challenge.other.example/widget')).needsPerson).toBe(true)
    expect(sized(big('https://provider.example/inner')).needsPerson).toBe(false)
    document.body.innerHTML = '<iframe src="https://ads.other.example/x"></iframe>'
    const f = document.querySelector('iframe')!; f.getBoundingClientRect = () => ({ width: 1, height: 1 }) as DOMRect
    expect(probe({ document, win: {}, isVisible: hidden, now: () => t, origin: 'https://provider.example', ...FOCUSED }).needsPerson).toBe(false)
  })
})

describe('GH2: pages that are finished with the person', () => {
  it('a home page with a search box in its header is finished (GET form, type=search, role=search; a text area never counts)', () => {
    expect(run('<header><form action="/search" method="get" role="search"><input type="text" name="q" placeholder="Search"><button>Go</button></form></header><main><a href="/x">Dashboard</a></main>').needsPerson).toBe(false)
    expect(run('<form method="get"><input type="search" name="q"></form>').needsPerson).toBe(false)
    expect(run('<form method="post" role="search"><input type="text" name="q"><button>Go</button></form>').needsPerson).toBe(false)
    expect(run('<form method="post"><textarea name="chat"></textarea><button>Ask</button></form>').needsPerson).toBe(false)
  })

  it('buttons alone are not a step: a POST form with only a submit (Sign out, Follow, Star) is finished', () => {
    expect(run('<form method="post" action="/logout"><button type="submit">Sign out</button></form><form method="post"><button>Star</button></form>').needsPerson).toBe(false)
  })

  it('a field that is hidden, disabled or read only is not something to fill; a hidden input never counts', () => {
    expect(run('<form method="post"><input type="password" hidden><input type="text" autocomplete="one-time-code" disabled><input type="hidden" name="t" value="x"><button>Go</button></form>').needsPerson).toBe(false)
    expect(run('<div style="display:none"><input type="password"></div>').needsPerson).toBe(false)
    expect(run('<input type="password" readonly>').needsPerson).toBe(false)
  })

  it('a plain page of links and text is finished', () => {
    expect(run('<nav><a href="/a">A</a></nav><h1>Welcome</h1><p>Hello</p>').needsPerson).toBe(false)
  })
})

describe('GH3: a page the person cannot touch right now still needs them', () => {
  it('a hidden document (another tab in front) or one without focus (the window is behind, or an operating-system dialog such as a security key prompt has it) needs the person, whatever it shows', () => {
    const home = '<nav><a href="/a">A</a></nav><h1>Welcome</h1>'
    expect(run(home).needsPerson).toBe(false)
    expect(run(home, { hasFocus: () => false }).needsPerson).toBe(true)
    expect(run(home, { visibilityState: 'hidden' }).needsPerson).toBe(true)
    expect(run(home, { visibilityState: 'prerender' }).needsPerson).toBe(true)
    expect(run(home, { hasFocus: () => true, visibilityState: 'visible' }).needsPerson).toBe(false)
  })
})

describe('GH2: the quiet clock and what leaves the tab', () => {
  it('quietMs counts from the first probe and from the last REAL input; a script\'s event is ignored', () => {
    const win: Record<string, unknown> = {}
    const q = () => probe({ document, win, isVisible: hidden, now: () => t, origin: 'https://provider.example', ...FOCUSED, trusted: (e: Event) => (e as Event & { real?: boolean }).real === true })
    document.body.innerHTML = '<p>home</p>'
    expect(q().quietMs).toBe(0)
    t += 5000
    expect(q().quietMs).toBe(5000)
    document.dispatchEvent(new Event('keydown')) // synthetic: ignored
    t += 1000
    expect(q().quietMs).toBe(6000)
    const real = new Event('keydown'); (real as Event & { real?: boolean }).real = true
    document.dispatchEvent(real)
    t += 2000
    expect(q().quietMs).toBe(2000)
  })

  it('the answer is exactly three facts: no page text, no address, never a field value', () => {
    const answer = run('<form method="post"><input type="text" autocomplete="one-time-code" value="SECRET-123456"><button>Go</button></form><p>Private page text</p>')
    expect(Object.keys(answer).sort()).toEqual(['needsPerson', 'quietMs', 'ready'])
    expect(JSON.stringify(answer)).not.toMatch(/SECRET|Private|provider/)
    expect(PROBE_SOURCE).not.toMatch(/\.value\b|innerText|textContent|innerHTML|outerHTML|location\.href|\.cookie|localStorage|fetch\(|XMLHttpRequest/)
  })

  it('whatever comes back through the host is read as the three facts; an unknown shape is "no answer"; a bad number is zero', () => {
    expect(readAnswer(null)).toBeNull()
    expect(readAnswer('x')).toBeNull()
    expect(readAnswer({ needsPerson: false, quietMs: 12, ready: true })).toEqual({ needsPerson: false, quietMs: 12, ready: true })
    expect(readAnswer({ quietMs: -5, extra: 'page text' })).toEqual({ needsPerson: true, quietMs: 0, ready: false })
    expect(readAnswer({ needsPerson: false, quietMs: Number.NaN, ready: 'yes' })).toEqual({ needsPerson: false, quietMs: 0, ready: false })
  })
})

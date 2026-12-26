// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW (security review): a known consent tool's selector is trusted for WHERE the control is, never for what it says. The real reject buttons of the known tools still get pressed; a sign-in button or any label that is
// not a reject choice, put under the same selector, is not. Real headless Chromium, local pages.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { disposePageSessions } from '../../src/cdp/page-sessions'
import type { ToolContext } from '../../src/contracts'
import { makeCtx } from '../tools/fakes'
import { call } from './hunt-common'
import { huntBrowser, huntServer, page, type HuntBrowser, type HuntHost, type HuntServer } from './hunt-host'

let b: HuntBrowser | undefined
let srv: HuntServer
const hosts: HuntHost[] = []

/** [name, box + control html builder (label -> html)] for the known tools the finder trusts by selector. */
const TOOLS: Array<[string, (label: string) => string]> = [
  ['onetrust', (l) => `<div id="onetrust-banner-sdk" style="padding:20px">We use cookies <button id="onetrust-reject-all-handler" onclick="window.pressed=1">${l}</button></div>`],
  ['cookiebot', (l) => `<div id="CybotCookiebotDialog" style="padding:20px">Cookies <button id="CybotCookiebotDialogBodyButtonDecline" onclick="window.pressed=1">${l}</button></div>`],
  ['didomi', (l) => `<div id="didomi-host" style="padding:20px">Cookies <button class="didomi-continue-without-agreeing" onclick="window.pressed=1">${l}</button></div>`],
  ['quantcast', (l) => `<div class="qc-cmp2-container" style="padding:20px">Cookies <div class="qc-cmp2-summary-buttons"><button mode="secondary" onclick="window.pressed=1">${l}</button></div></div>`],
  ['trustarc', (l) => `<div id="truste-consent-track" style="padding:20px">Cookies <button id="truste-consent-required" onclick="window.pressed=1">${l}</button></div>`],
  ['google-funding-choices', (l) => `<div class="fc-consent-root" style="padding:20px">Cookies <button class="fc-cta-do-not-consent" onclick="window.pressed=1">${l}</button></div>`],
  ['klaro', (l) => `<div class="klaro" style="padding:20px">Cookies <button class="cn-decline" onclick="window.pressed=1">${l}</button></div>`],
  ['cookie-notice', (l) => `<div id="cookie-notice" style="padding:20px">Cookies <button id="cn-refuse-cookie" onclick="window.pressed=1">${l}</button></div>`],
  ['axeptio', (l) => `<div id="axeptio_overlay" style="padding:20px">Cookies <button id="axeptio_btn_dismiss" onclick="window.pressed=1">${l}</button></div>`],
  ['usercentrics', (l) => `<div id="usercentrics-root" style="padding:20px">Cookies <button id="deny" onclick="window.pressed=1">${l}</button></div>`],
]
const REAL: Record<string, string[]> = {
  onetrust: ['Reject All', 'Reject all'],
  cookiebot: ['Decline', 'Use necessary cookies only'],
  didomi: ['Continue without agreeing', 'Disagree'],
  quantcast: ['I DO NOT ACCEPT', 'DISAGREE', 'Reject all'],
  trustarc: ['Required Cookies Only', 'Reject all'],
  'google-funding-choices': ['Do not consent', 'Reject all'],
  klaro: ['I decline', 'Decline'],
  'cookie-notice': ['No', 'Decline'],
  axeptio: ['Non merci', 'Continuer sans accepter', 'Refuser'],
  usercentrics: ['Deny', 'Deny all'],
}
const ATTACK = ['Continue as Anna', 'Sign in with Google', 'Log in', 'Use your Google account', 'Continue with Apple', 'Sign in', 'Accept the terms', 'Yes, I am over 18', 'Open my account']

beforeAll(async () => {
  b = await huntBrowser()
  srv = await huntServer({})
  for (const [name, html] of TOOLS) for (const label of [...(REAL[name] ?? []), ...ATTACK]) srv.route(`/c/${name}/${encodeURIComponent(label)}`, page(`<h1>Article</h1><p>Some text.</p>${html(label)}`, 'Article'))
}, 60_000)
afterAll(async () => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
  await b?.close()
  await srv?.close()
})

async function pressOn(name: string, label: string): Promise<{ ok: boolean; pressed: boolean }> {
  const host = await b!.host({ armLoad: true })
  hosts.push(host)
  const id = await host.add(srv.url(`/c/${name}/${encodeURIComponent(label)}`))
  const ctx = makeCtx(host, [id]) as ToolContext
  await new Promise((r) => setTimeout(r, 400))
  const r = await call(ctx, 'dismiss_consent', { tab: id })
  const pressed = Boolean(await host.tabs.get(id)!.page.evaluate(() => (window as unknown as { pressed?: number }).pressed === 1))
  return { ok: r.ok, pressed }
}

const run = (name: string, fn: () => Promise<void>) => test(name, async (c) => { if (!b) return c.skip(); await fn() }, 60_000)

describe('the real reject buttons of the known consent tools are still pressed', () => {
  for (const [name] of TOOLS) for (const label of REAL[name] ?? []) {
    run(`${name}: "${label}"`, async () => {
      const r = await pressOn(name, label)
      expect(r.ok, 'the tool finds it').toBe(true)
      expect(r.pressed, 'and presses it').toBe(true)
    })
  }
})

describe('a sign-in button, or a label that is no reject choice, under a known tool\'s selector is never pressed', () => {
  for (const [name] of TOOLS.slice(0, 5)) for (const label of ATTACK) {
    run(`${name}: "${label}"`, async () => {
      const r = await pressOn(name, label)
      expect(r.pressed).toBe(false)
      expect(r.ok).toBe(false)
    })
  }
})

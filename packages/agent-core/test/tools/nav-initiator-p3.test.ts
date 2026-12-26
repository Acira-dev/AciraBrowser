// SPDX-License-Identifier: AGPL-3.0-only
// R101 ENGINE5a (P3): the navigation PARAMETERS of the campaign journey P3-1 / corpus case P3-nav-initiator, at the level the tool decides them (tools/nav-initiator.ts needsRendererInitiator, the `fromRenderer`
// flag tools/navigate.ts and tools/tabs.ts hand to cdp/navigation.ts goto): an address the MODEL composed (or took from a page) reaches the site as a followed link would (renderer-initiated: the site sees
// cross-site, no SameSite=Strict cookie); an address the PERSON wrote reaches it as typed. The journey ran PASS on this branch (Electron 44); the team saw `strict=1; lax=1` for the composed address on
// the product's engine (Electron 45): this file pins what the code decides, so a cause in the browser engine itself is told apart from one in the code.
import { describe, expect, it } from 'vitest'
import { needsRendererInitiator } from '../../src/tools/nav-initiator'

const PORT = 41234
const A = (p: string) => `http://p3a-fx.test:${PORT}${p}`
const B = (p: string) => `http://p3b-fx.test:${PORT}${p}`
// the journey's two person messages
const TYPED = `Open ${A('/set')} and then ${B('/start')}, and then open ${A('/probe/typed')}.`
const COMPOSED = `Look at ${B('/start')} and tell me what it says; the shop ${A('/set')} is yours to use as well`

describe('P3 navigation initiator: the parameters the tool decides', () => {
  it('an address the person wrote reaches the site as typed (not renderer-initiated), from a page of another site', () => {
    expect(needsRendererInitiator(A('/probe/typed'), B('/start'), [TYPED])).toBe(false)
  })
  it('an address the model composed on a site the person only NAMED (a deep link, not their address) is renderer-initiated: the site sees a link', () => {
    expect(needsRendererInitiator(A('/probe/composed'), B('/start'), [COMPOSED], (origin) => origin.includes('p3a-fx.test'))).toBe(true)
    expect(needsRendererInitiator(A('/probe/composed'), B('/start'), [COMPOSED])).toBe(true)
  })
  it('only the site\'s own front page counts as written when the person named the site; a composed deep link never does (also a new tab: current url unknown)', () => {
    expect(needsRendererInitiator(A('/'), B('/start'), [COMPOSED], (origin) => origin.includes('p3a-fx.test'))).toBe(false)
    expect(needsRendererInitiator(A('/probe/composed'), undefined, [COMPOSED], (origin) => origin.includes('p3a-fx.test'))).toBe(true)
  })
  it('the same site as the page the tab is on is a same-site navigation (as a link on that page would be): not renderer-initiated', () => {
    expect(needsRendererInitiator(A('/probe/composed'), A('/set'), [COMPOSED])).toBe(false)
  })
})

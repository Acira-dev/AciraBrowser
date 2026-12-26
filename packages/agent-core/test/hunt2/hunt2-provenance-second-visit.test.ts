// SPDX-License-Identifier: AGPL-3.0-only
// Agent review round 2 (19 Dec 2026), review F1 / area provenance V5, the core side: the facts of the founder-like "Research Lyon" run, as the proof codes recorded them. Visit 1 and visit 2 of one public site
// differ ONLY in credentialSubmitted (tab0 -> tab1), which the desktop set because the agent's own second tab counted as "a second tab on the site" (fixed in desktop/agent/site-labels.cjs, tested in
// tests/agent-shell/hunt2-provenance-agent-tabs.test.cjs). With the desktop answering false for the agent's own tabs, the second visit is public like the first; a sign-in anywhere still makes it unproven.
import { describe, expect, it } from 'vitest'
import { labelRead, type SiteFacts } from '../../src/policy/labels'

const T0 = 1_766_000_000_000
/** get1:login0:auth0:ip0:ck1:st0:prior1:tab?:xr0:ck1n:touchn:in0:af0:pt0 */
const visit = (credentialSubmitted: boolean, over: Partial<SiteFacts> = {}): SiteFacts => ({ plainGet: true, storedCredential: false, httpAuth: false, remotePrivate: false, cookies: true, storage: false, priorClean: true, credentialSubmitted, crossSiteRedirect: false, firstCookieAt: T0 + 500, runFirstTouchAt: T0, signedInThisRun: false, addressFromPrivate: false, privateTypedHere: false, ...over })
const L = (f: SiteFacts) => labelRead({ origin: 'https://en.wikipedia.org', url: 'https://en.wikipedia.org/wiki/Paris', profileId: 'p', homeProfileId: 'p', facts: f })

describe('V5 (core): the second visit of a public site whose cookie the site set during this run', () => {
  it('no sign-in anywhere (the agent\'s own second tab is not one): public, like the first visit', () => {
    expect(L(visit(false))).toEqual({ label: 'public', why: 'anonymous_this_run' })
  })
  it('kept: a credential form may have been submitted on the site in another tab: unproven', () => {
    expect(L(visit(true))).toMatchObject({ label: 'unproven', why: 'cookies_held' })
  })
  it('kept: a cookie older than the run (the person\'s own session), a sign-in this run, a saved login: never public', () => {
    expect(L(visit(false, { firstCookieAt: 0 })).label).toBe('unproven')
    expect(L(visit(false, { firstCookieAt: T0 - 1 })).label).toBe('unproven')
    expect(L(visit(false, { signedInThisRun: true })).label).toBe('private')
    expect(L(visit(false, { storedCredential: true })).label).toBe('unproven')
  })
})

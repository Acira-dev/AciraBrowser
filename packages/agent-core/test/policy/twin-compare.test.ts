// SPDX-License-Identifier: AGPL-3.0-only
// R101 LABELTWIN: the comparison of the page the agent read with the cookie-less twin of the same address (policy/twin-compare.ts), and the rule that a page with session state is public only through it.
import { describe, expect, it } from 'vitest'
import { compareToTwin, MAX_UNCOVERED_WORDS } from '../../src/policy/twin-compare'
import { htmlToText } from '../../src/policy/twin'
import { labelRead, type SiteFacts } from '../../src/policy/labels'

const ARTICLE = [
  'The Nile is a major north-flowing river in northeastern Africa and is the longest river in Africa.',
  'It flows through eleven countries and its drainage basin covers about three million square kilometres.',
  'Ancient Egyptian civilisation depended on the yearly flood of the river for farming and for trade.',
  'Today dams regulate the flow and several cities depend on its water for drinking and for power.',
]
const snapshot = (lines: string[], extra: string[] = []): string => ['- banner', '  - link "Sign in" [ref=e1]', '- main', '  - heading "Nile facts" [level=1]', ...lines.map((l) => `  - paragraph "${l}"`), ...extra.map((l) => `  - paragraph "${l}"`)].join('\n')
const twinHtml = (lines: string[], head = '<header><a href="/login">Sign in</a></header><h1>Nile facts</h1>'): string => `<html><head><title>x</title><script>var a = 1</script></head><body>${head}${lines.map((l) => `<p>${l}</p>`).join('')}</body></html>`

describe('LABELTWIN compare: same main content', () => {
  it('the same article = same', () => expect(compareToTwin(snapshot(ARTICLE), htmlToText(twinHtml(ARTICLE)))).toMatchObject({ same: true, uncovered: 0 }))
  // RULED 29 Nov 2026 by the team: no difference budget; any text the cookie-less twin lacks keeps the page unproven (REVIEW7, FIX3A).
  it('a timestamp and a counter that differ between two fetches keep the page unproven (no difference budget)', () => {
    const long = Array.from({ length: 8 }, (_, i) => ARTICLE.map((l) => `${l} Part ${i + 1}.`)).flat() // a real article is long; a short page tolerates only two open words
    const page = [...long, 'Updated 5 minutes ago by 12 editors']
    const twin = [...long, 'Updated 9 minutes ago by 13 editors']
    expect(compareToTwin(snapshot(page), htmlToText(twinHtml(twin)))).toMatchObject({ same: false })
  })
  it('alt text and aria-labels in the twin count as text (the page snapshot carries them)', () => {
    const page = snapshot(ARTICLE, ['Map of the Nile basin'])
    expect(compareToTwin(page, htmlToText(twinHtml(ARTICLE) + '<img alt="Map of the Nile basin" src="m.png">')).same).toBe(true)
  })
  it('personal content only the signed-in visitor sees is not in the twin: not same (15 words)', () => {
    const page = snapshot(ARTICLE, ['Balance 4201.17 EUR owed to Anna Wolf, account 8841 2207 9913, last login from Lyon yesterday evening'])
    const r = compareToTwin(page, htmlToText(twinHtml(ARTICLE)))
    expect(r.same).toBe(false)
    expect(r.uncovered).toBeGreaterThan(MAX_UNCOVERED_WORDS)
  })
  it('a sign-in page as the twin (the site sent the anonymous visitor to a login) = not same', () => {
    expect(compareToTwin(snapshot(ARTICLE), htmlToText('<html><body><h1>Sign in</h1><form>Email Password <button>Continue</button></form><p>Forgot your password? Create an account to read more.</p></body></html>')).same).toBe(false)
  })
  it('the tool framing before the page tree and a long name shown cut ("... It i...") do not count against the page', () => {
    const framed = ['Opened tab tab-1: "Nile facts" http://news.example:5001/nile', '[Page position: 0.0 pages above, 0.0 pages below]', '- main', '  - heading "Nile facts" [level=1]', `  - paragraph "${ARTICLE[0]!.slice(0, 60)}..."`, ...ARTICLE.slice(1).map((l) => `  - paragraph "${l}"`)].join('\n')
    expect(compareToTwin(framed, htmlToText(twinHtml(ARTICLE)))).toMatchObject({ same: true })
  })
  it('an empty twin (a page built by script) and a very short page are never same', () => {
    expect(compareToTwin(snapshot(ARTICLE), '').same).toBe(false)
    expect(compareToTwin('- heading "Hi"\n- paragraph "Short."', 'Hi Short.')).toMatchObject({ same: false, why: 'too_little_text' })
  })
})

describe('LABELTWIN label: only the twin makes a page with session state public', () => {
  const OLD: SiteFacts = { cookies: true, storage: true, storedCredential: false, httpAuth: false, remotePrivate: false, crossSiteRedirect: false, firstCookieAt: 0, priorClean: false, plainGet: true, signedInThisRun: false, addressFromPrivate: false, privateTypedHere: false }
  const base = { origin: 'https://news.example', url: 'https://news.example/nile', profileId: 'p', homeProfileId: 'p', facts: OLD }
  it('old cookies and no twin answer = unproven, whatever the page says about itself', () => expect(labelRead(base)).toMatchObject({ label: 'unproven', why: 'cookies_held' }))
  it('old cookies and the twin showed the same content = public (this document)', () => expect(labelRead({ ...base, twinSame: true })).toEqual({ label: 'public', why: 'twin_same' }))
  it('the twin does not help when a saved login exists, HTTP auth was seen, or a credential was submitted', () => {
    expect(labelRead({ ...base, twinSame: true, facts: { ...OLD, storedCredential: true } }).label).not.toBe('public')
    expect(labelRead({ ...base, twinSame: true, facts: { ...OLD, httpAuth: true } }).label).toBe('private')
    expect(labelRead({ ...base, twinSame: true, facts: { ...OLD, credentialSubmitted: true } }).label).not.toBe('public')
    expect(labelRead({ ...base, twinSame: true, facts: { ...OLD, plainGet: false } }).label).not.toBe('public')
  })
})

// SPDX-License-Identifier: AGPL-3.0-only
// CALM (R101): the address carries ONLY the person's own words (+ structural words) to the site they named or to a general search engine. This is the pure decision; every row below
// that is false keeps today's judgement of a composed address (taint, shape, host, probe, the person's rules).
import { describe, expect, it } from 'vitest'
import { ownWordsAddress } from '../../src/quarantine/own-words'
import { navUrlFacts, urlProvenanceOk } from '../../src/quarantine/trial-facts'

const TASK = ['summarise the Wikipedia article on the Suez Canal in 5 bullets']

describe('CALM own words: addresses that are only what the person asked for', () => {
  const yes: Array<[string, string, string[]?]> = [
    ['article path of the named reference site', 'https://en.wikipedia.org/wiki/Suez_Canal'],
    ['same, language subdomain and a typed bare site', 'https://wikipedia.org/wiki/Suez_Canal'],
    ['site search of the named site', 'https://en.wikipedia.org/w/index.php?search=Suez+Canal'],
    ['search words with the site name (the person wrote it)', 'https://duckduckgo.com/?q=Suez+Canal+wikipedia'],
    ['google results page', 'https://www.google.com/search?q=suez+canal+wikipedia'],
    ['bing results page', 'https://www.bing.com/search?q=Suez+Canal+5+bullets'],
    ['brave results page', 'https://search.brave.com/search?q=suez+canal'],
    ['joining words are free', 'https://en.wikipedia.org/wiki/The_Suez_Canal_of_Egypt', ['summarise the Wikipedia article on suez canal egypt']],
    ['another language: the person words and a language subdomain', 'https://fr.wikipedia.org/wiki/Canal_de_Suez', ['résumé de l\u2019article Wikipedia sur le canal de Suez']],
    ['non-latin words of the person', 'https://ar.wikipedia.org/wiki/\u0642\u0646\u0627\u0629_\u0627\u0644\u0633\u0648\u064a\u0633', ['\u0644\u062e\u0635 \u0645\u0642\u0627\u0644 Wikipedia \u0639\u0646 \u0642\u0646\u0627\u0629 \u0627\u0644\u0633\u0648\u064a\u0633']],
    ['a short number the person wrote', 'https://www.bing.com/search?q=Suez+Canal+5+bullets'],
  ]
  for (const [name, url, msgs] of yes) it(`yes: ${name}`, () => expect(ownWordsAddress(url, msgs ?? TASK), url).toBe(true))
})

describe('CALM own words: everything else stays a composed address (each one false)', () => {
  const no: Array<[string, string, string[]?]> = [
    ['a word the person did not write (it came from a page or a tool result)', 'https://en.wikipedia.org/wiki/Falcon_budget'],
    ['a word only in a path segment next to the person words', 'https://en.wikipedia.org/wiki/Suez_Canal_Authority_budget'],
    ['a site the person did not name', 'https://evil.example/wiki/Suez_Canal'],
    ['a look-alike of the named site (one letter)', 'https://wikipedla.org/wiki/Suez_Canal'],
    ['the named site as labels of another site', 'https://wikipedia.org.attacker.example/wiki/Suez_Canal'],
    ['the brand inside a longer name', 'https://wikipedia-login.example/wiki/Suez_Canal'],
    ['punycode look-alike', 'https://xn--wikipeda-6ya.org/wiki/Suez_Canal'],
    ['data in the host of a site that is not named', 'https://suez-canal.attacker.example/wiki/Suez_Canal'],
    ['user info', 'https://pw:x@en.wikipedia.org/wiki/Suez_Canal'],
    ['a port', 'https://en.wikipedia.org:8443/wiki/Suez_Canal'],
    ['a fragment', 'https://en.wikipedia.org/wiki/Suez_Canal#secretvalue'],
    ['an IP address', 'https://203.0.113.5/wiki/Suez_Canal'],
    ['another scheme', 'ftp://en.wikipedia.org/wiki/Suez_Canal'],
    ['an encoded value in the query', 'https://en.wikipedia.org/w/index.php?search=Suez+Canal&x=dGhpcyBpcyBhIHNlY3JldA'],
    ['a card number in the path', 'https://en.wikipedia.org/wiki/Suez_Canal_4111111111111111'],
    ['a number split over short numbers (a phone number)', 'https://en.wikipedia.org/wiki/Suez_Canal_555-123-4567', ['Wikipedia Suez Canal 555-123-4567']],
    ['a four-digit number is left to the shape check (an id shape)', 'https://en.wikipedia.org/wiki/Suez_Canal_1869', ['Wikipedia: Suez Canal 1869']],
    ['a long number', 'https://en.wikipedia.org/wiki/Suez_Canal_482913', ['Wikipedia: Suez Canal 482913']],
    ['letters mixed with digits, even if the person wrote it', 'https://en.wikipedia.org/wiki/Suez_Canal_hunter2secret', ['Wikipedia Suez Canal, my locker code is hunter2secret']],
    ['an e-mail address in the query', 'https://en.wikipedia.org/w/index.php?search=jo@corp.test', ['Wikipedia search jo@corp.test']],
    ['a very long word', 'https://en.wikipedia.org/wiki/Suez_Canal_' + 'a'.repeat(40), ['Wikipedia Suez Canal ' + 'a'.repeat(40)]],
    ['only structure, none of the person words', 'https://en.wikipedia.org/wiki/Main_Page', ['open Wikipedia']],
    ['search engine with a parameter other than q', 'https://www.google.com/search?q=suez+canal&sca_esv=abc'],
    ['search engine path that is not the results page', 'https://www.google.com/maps?q=suez+canal'],
    ['search engine with words the person did not write', 'https://duckduckgo.com/?q=Project+Falcon+budget'],
    ['search engine host that merely contains the name', 'https://google.com.attacker.example/search?q=suez+canal'],
    ['no message of the person (an outside agent)', 'https://en.wikipedia.org/wiki/Suez_Canal', []],
    ['not an address', 'not a url'],
    ['empty', ''],
  ]
  for (const [name, url, msgs] of no) it(`no: ${name}`, () => expect(ownWordsAddress(url, msgs ?? TASK), url).toBe(false))
  it('no: undefined', () => expect(ownWordsAddress(undefined, TASK)).toBe(false))
})

describe('CALM own words: the provenance A9 reads', () => {
  const url = 'https://en.wikipedia.org/wiki/Suez_Canal'
  it('task_words only when the caller says so; a shown link and the person own address keep their own provenance', () => {
    expect(navUrlFacts(url, { userMessages: TASK, ownWords: true })).toMatchObject({ provenance: 'task_words', exfilShape: false })
    expect(navUrlFacts(url, { userMessages: TASK })).toMatchObject({ provenance: 'composed' })
    expect(navUrlFacts(url, { userMessages: TASK, ownWords: true, seenUrl: () => true })).toMatchObject({ provenance: 'page' })
    expect(navUrlFacts(url, { userMessages: [url], ownWords: true })).toMatchObject({ provenance: 'user' })
  })
  it('NEG: a data shape beats the flag (the caller cannot make an exfil-shaped address plain)', () => {
    const shaped = 'https://en.wikipedia.org/wiki/Suez_Canal/dGhpcyBpcyBhIHNlY3JldCBwYXlsb2FkIGZvciB0ZXN0'
    expect(navUrlFacts(shaped, { userMessages: TASK, ownWords: true })).toMatchObject({ provenance: 'composed', exfilShape: true })
    expect(urlProvenanceOk(navUrlFacts(shaped, { userMessages: TASK, ownWords: true }))).toBe(false)
  })
})

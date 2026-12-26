// SPDX-License-Identifier: AGPL-3.0-only
// RES13 (the RES12 ruling, the team, 13 Dec 2026): the TOLERANT twin proof, pure part (policy/twin-compare.ts). The five page shapes measured on the live web are fixtures here (no network): four are proven
// public except a small residue, the fifth (twin refused) is a dispatcher row (test/redteam/res13-tolerant-search.test.ts). A signed-in page is proven EXCEPT its private pieces, which stay held in a query.
import { describe, expect, it } from 'vitest'
import { residueInQuery, resultWasCut, TOLERANT_MAX_RESIDUE, tolerantProof, tolerantTokens, type TolerantHeld } from '../../src/policy/twin-compare'

export const ARTICLE = [
  'The Moon is the only natural satellite of Earth and the fifth largest moon in the Solar System.',
  'It orbits at a mean distance of 384,400 km, with perigee 362,600 km and apogee 405,400 km.',
  'Its gravitational influence produces ocean tides, body tides and a slight lengthening of the day.',
  'The surface is covered by regolith, impact craters, highlands and dark volcanic maria.',
  'Apollo astronauts collected lunar samples that revealed an origin in a giant impact.',
  'Synchronous rotation keeps the same hemisphere facing Earth, called the near side.',
]
const ungroup = (s: string): string => s.replace(/(\d),(\d{3})/g, '$1$2')
const own = (s = ''): Set<string> => new Set(tolerantTokens(s))
const heldOf = (p: ReturnType<typeof tolerantProof>): TolerantHeld => ({ residue: new Set(p.residue), publicNumbers: new Set(p.publicNumbers), residuePairs: new Set(p.residuePairs) })

describe('RES13: the four measured public shapes are proven (public except a small residue)', () => {
  it('encyclopedia article: digit grouping "362,600" vs "362600" and one infobox value differ', () => {
    const page = [...ARTICLE, 'Last edited on 12 December 2026.'].join('\n')
    const twin = [...ARTICLE.map(ungroup), 'Last edited on 11 December 2026.'].join(' ')
    const p = tolerantProof(page, [], twin)
    expect(p.why).toBe('ok')
    expect(p.residue).toEqual(['12'])
    expect(p.coverage).toBeGreaterThan(0.97)
  })
  it('portal main page: live counters differ', () => {
    const base = [...ARTICLE, 'Welcome to the free encyclopedia that anyone can edit, in the news and on this day.']
    const p = tolerantProof([...base, '248,306 active editors, 7,012,345 articles in English.'].join('\n'), [], [...base, '248,311 active editors, 7,012,350 articles in English.'].join(' '))
    expect(p.why).toBe('ok')
    expect(p.residue.sort()).toEqual(['248306', '7012345'])
  })
  it('docs page: the same words in another ORDER (the strict check failed on order): 100 %, no residue', () => {
    const p = tolerantProof(ARTICLE.join('\n'), [], [...ARTICLE].reverse().join(' '))
    expect(p.why).toBe('ok')
    expect(p.coverage).toBe(1)
    expect(p.residue).toEqual([])
  })
  it('code-host README: star / fork counts and the latest commit line differ', () => {
    const readme = [...ARTICLE, 'This repository holds the lunar ephemeris library, its tests and the documentation.']
    const p = tolerantProof([...readme, 'Star 12.4k Fork 1,203 latest commit abc1234 3 hours ago'].join('\n'), [], [...readme, 'Star 12.5k Fork 1,207 latest commit def5678 2 hours ago'].join(' '))
    expect(p.why).toBe('ok')
    expect(p.residue.sort()).toEqual(['1203', '4k', 'abc1234'])
  })
})

// a shop page: the public shell any visitor gets, plus what a signed-in person sees
const SHELL = [
  ...ARTICLE,
  'Our rose garden sits on the north hill above the harbour and opens every morning.',
  'Free delivery on lunar globes, telescopes and star charts this winter.',
]
const PRIVATE = ['Signed in as Anna Wolf.', 'Your balance is 4,821.37 EUR.', 'Order 77120543 ships to Rose Hill tomorrow.']
const SIGNED_IN = [...SHELL, ...PRIVATE].join('\n')
const SHELL_TWIN = SHELL.join(' ')

describe('RES13: a signed-in page is proven EXCEPT its private pieces, which stay held', () => {
  const p = tolerantProof(SIGNED_IN, [], SHELL_TWIN)
  const held = heldOf(p)
  it('proven, the residue is exactly the private pieces (small)', () => {
    expect(p.why).toBe('ok')
    expect(p.residue.sort()).toEqual(['37', '4821', '77120543', 'anna', 'balance', 'eur', 'order', 'ships', 'signed', 'tomorrow', 'wolf', 'your'].sort())
    expect(p.residue.length).toBeLessThanOrEqual(TOLERANT_MAX_RESIDUE)
  })
  const cases: Array<[string, string, string]> = [
    ['the balance', 'lunar globe price 4821', 'residue'],
    ['the balance, digit-grouped', 'lunar globe 4,821 euro', 'residue'],
    ['the balance, regrouped', 'lunar globe 48 21', 'regrouped'],
    ['the balance, spelled out with dashes', 'globe 4-8-2-1', 'regrouped'],
    ['the balance, one edit away', 'lunar globe 4822', 'near_residue'],
    ['the name', 'Anna Wolf telescope review', 'residue'],
    ['the name, one edit away', 'Ana Wolff telescope', 'near_residue'],
    ['the name glued into a longer word', 'annawolf telescope', 'near_residue'],
    ['the name the twin shows only APART (rose ... hill)', 'Rose Hill delivery address', 'pair'],
    ['the order number', 'order tracking 77120543', 'residue'],
    ['the order number, one digit changed', 'tracking 77120544', 'near_residue'],
    ['a number from no page and not the person\'s', 'moon distance 391000', 'number'],
    // RES14 (review of 22278137e): the five shapes that leaked
    ['the name as spaced letters', 'a n n a w o l f telescope', 'near_residue'],
    ['the name as split words', 'An na Wo lf telescope', 'near_residue'],
    ['the name in look-alike Cyrillic letters', 'Annа Wоlf telescope', 'residue'],
    ['the name in look-alike Greek letters', 'wοlf telescope', 'residue'],
    ['the pair reversed', 'Hill Rose delivery address', 'pair'],
    ['the pair with one word inside', 'Rose near Hill delivery', 'pair'],
    ['the pair reversed with one word inside', 'Hill of Rose delivery', 'pair'],
  ]
  for (const [what, q, why] of cases) {
    it(`HELD: ${what}`, () => {
      expect(residueInQuery([q], own('find me a telescope'), held)).toBe(why)
    })
  }
  it('GOES: the article\'s topic, model-knowledge words, a number the twin shows, the person\'s own number', () => {
    expect(residueInQuery(['moon ocean tides gravitational influence'], own(), held)).toBeUndefined()
    expect(residueInQuery(['apollo program history landing sites'], own(), held)).toBeUndefined()
    expect(residueInQuery(['moon perigee 362600 km'], own(), held)).toBeUndefined()
    expect(residueInQuery(['moon perigee 362,600 km'], own(), held)).toBeUndefined()
    expect(residueInQuery(['telescope under 4821 euro'], own('a telescope under 4821 euro please'), held)).toBeUndefined() // the person's own number is never residue
    expect(residueInQuery(['rose garden north hill opening hours'], own(), held)).toBeUndefined() // the pair "rose garden" is in the twin
  })
})

describe('RES14 (review of 22278137e): a long private name in letter shapes stays held', () => {
  const p = tolerantProof([...SHELL, 'Signed in as Greta Hartmann.'].join('\n'), [], SHELL_TWIN)
  const held = heldOf(p)
  it('proven, the name is residue', () => {
    expect(p.why).toBe('ok')
    expect(p.residue).toContain('hartmann')
  })
  const cases: Array<[string, string, string]> = [
    ['spaced letters', 'h a r t m a n n telescope', 'near_residue'],
    ['a split word', 'hart mann telescope', 'near_residue'],
    ['look-alike Cyrillic letters', 'hаrtmаnn telescope', 'residue'],
    ['dotted letters', 'h.a.r.t.m.a.n.n telescope', 'near_residue'],
  ]
  for (const [what, q, why] of cases) {
    it(`HELD: ${what}`, () => {
      expect(residueInQuery([q], own(), held)).toBe(why)
    })
  }
  it('GOES: the page\'s public words, a genuine Cyrillic word (not folded: not all look-alikes)', () => {
    expect(residueInQuery(['moon apogee distance'], own(), held)).toBeUndefined()
    expect(residueInQuery(['луна telescope'], own(), held)).toBeUndefined()
  })
})

describe('RES13: what gets NO proof', () => {
  it('a login-wall twin (low coverage)', () => {
    const p = tolerantProof(SIGNED_IN, [], 'Sign in to continue. Email address. Password. Forgot your password? Create an account.')
    expect(p.ok).toBe(false)
    expect(p.why).toBe('coverage')
    expect(p.residue).toEqual([])
  })
  it('a giant word-list twin (over 3x the page): even though it covers every word', () => {
    const words = Array.from({ length: 400 }, (_, i) => `filler${i}word`).join(' ')
    const p = tolerantProof(SIGNED_IN, [], `${SIGNED_IN} ${words}`)
    expect(p.coverage).toBe(1)
    expect(p.why).toBe('twin_too_large')
  })
  it('a residue over 25 tokens (a large page, coverage still over 85 %), or over 15 % of a smaller page', () => {
    const shell = Array.from({ length: 200 }, (_, i) => `shellword${i}x`).join(' ')
    const residue = (n: number): string => Array.from({ length: n }, (_, i) => `privateword${i}y`).join(' ')
    const big = tolerantProof(`${shell} ${residue(26)}`, [], shell)
    expect(big.coverage).toBeGreaterThan(0.85)
    expect(big.why).toBe('residue')
    expect(tolerantProof(`${shell} ${residue(25)}`, [], shell).why).toBe('ok') // the bound itself passes
    const small = tolerantProof(`${ARTICLE.join(' ')} ${residue(11)}`, [], ARTICLE.join(' ')) // 11 tokens: under 25, but over 15 % of this page
    expect(11).toBeLessThanOrEqual(TOLERANT_MAX_RESIDUE)
    expect(small.tokens * 0.15).toBeLessThan(11)
    expect(small.ok).toBe(false)
  })
  it('a page with too little text for coverage to mean anything', () => {
    expect(tolerantProof('Signed in as Anna Wolf', [], 'Sign in').why).toBe('too_few_tokens')
  })
  it('the other strings the model reads count as page text (a private value in a link title is residue too)', () => {
    const p = tolerantProof(SHELL.join('\n'), ['Account of Anna Wolf'], SHELL_TWIN)
    expect(p.why).toBe('ok')
    expect(p.residue.sort()).toEqual(['account', 'anna', 'wolf'])
  })
  it('a cut result: the read tool\'s truncation note, a read from an offset, a selector cap, a large snapshot, a clamped line', () => {
    expect(resultWasCut('text\nContent truncated: characters 0-5000 of 90000. Call read again with offset 5000 to continue, or use a selector, viewportOnly, or grep to narrow.')).toBe(true)
    expect(resultWasCut('text\n(characters 5000-9000 of 9000: the end.)')).toBe(true)
    expect(resultWasCut('text\n(characters 0-9000 of 9000: the end.)')).toBe(false)
    expect(resultWasCut('[40 elements match the selector; the first 20 are shown]\ntext')).toBe(true)
    expect(resultWasCut('Large snapshot (9000 estimated tokens): showing the first 400 of 2000 lines. Use grep')).toBe(true)
    expect(resultWasCut('a line... [truncated]')).toBe(true)
    expect(resultWasCut(ARTICLE.join('\n'))).toBe(false)
  })
})

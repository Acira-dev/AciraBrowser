// SPDX-License-Identifier: AGPL-3.0-only
// CARD2 D (RULED 11 Dec 2026 by the founder's design): a bare go-ahead ("do it", "go ahead") is read together with the person's previous message of the same chat.
// No word list: the previous message goes through the same reader. It can only ADD a card.
import { describe, expect, it } from 'vitest'
import { taskIntent, taskIntentWithPrevious } from '../../src/policy/intent'
import { ACT_PHRASES, NOT_ACT_PHRASES } from './intent-phrases'

const BUY = 'open amazon and add a steak knife to my cart'
const WEATHER = 'what is the weather in Paris'

describe('CARD2 D: the last message and, for a bare go-ahead, the previous one', () => {
  it('a bare go-ahead after a message that acts reads as acting, with that message\'s sites and kinds', () => {
    for (const go of ['do it', 'yes please', 'oui vas-y', 'hazlo', 'mach es', 'continue']) {
      const r = taskIntentWithPrevious(go, BUY)
      expect(r.kind, go).toBe('act')
      expect(r.sites.length, go).toBeGreaterThan(0)
      expect(r.actionClasses.length, go).toBeGreaterThan(0)
    }
  })

  it('after a message that only reads, a go-ahead stays what it was on its own', () => {
    for (const go of ['do it', 'thanks']) expect(taskIntentWithPrevious(go, WEATHER)).toEqual(taskIntent(go))
  })

  it('with no previous message, or a message that names a site / acts / is long, nothing changes', () => {
    expect(taskIntentWithPrevious('do it', undefined)).toEqual(taskIntent('do it'))
    expect(taskIntentWithPrevious('go to https://shop.example and look', BUY)).toEqual(taskIntent('go to https://shop.example and look'))
    expect(taskIntentWithPrevious('buy a headset on amazon', WEATHER)).toEqual(taskIntent('buy a headset on amazon'))
    const long = 'please tell me what you think about the quality of these headsets today'
    expect(taskIntentWithPrevious(long, BUY)).toEqual(taskIntent(long))
  })

  it('the corpus: no acting message ever loses its card; the reading ones that gain one are the short, site-less, kind-less ones only', () => {
    const gained: string[] = []
    for (const m of ACT_PHRASES) {
      for (const before of [BUY, WEATHER, 'hello', undefined]) expect(taskIntentWithPrevious(m, before).kind, `${m} | ${before}`).toBe('act')
    }
    for (const m of NOT_ACT_PHRASES) {
      const alone = taskIntent(m)
      const joined = taskIntentWithPrevious(m, BUY)
      if (alone.kind !== 'act' && joined.kind === 'act') gained.push(m)
      // after a previous message that does not act, nothing is ever added
      expect(taskIntentWithPrevious(m, WEATHER)).toEqual(alone)
    }
    for (const m of gained) {
      expect(taskIntent(m).sites, m).toEqual([])
      expect(taskIntent(m).actionClasses, m).toEqual([])
      expect(m.trim().split(/\s+/).length, m).toBeLessThanOrEqual(5)
    }
    // eslint-disable-next-line no-console
    console.log(`CARD2 D corpus: ${ACT_PHRASES.length} acting phrases lose 0 cards; ${gained.length} of ${NOT_ACT_PHRASES.length} reading phrases gain one after an acting message: ${JSON.stringify(gained)}`)
  })
})

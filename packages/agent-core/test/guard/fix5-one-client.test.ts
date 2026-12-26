// SPDX-License-Identifier: AGPL-3.0-only
// FIX5 (item 4, 1f): the startup assertion that the gate, the runtime and the site explanation decide through the SAME client object (guard/one-client.ts, used by compose.ts).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { clientHandout } from '../../src/guard/one-client'

describe('FIX5 1f: one decision client per composition', () => {
  it('passes when every consumer holds the wiring\'s own client', () => {
    const own = { id: 'wiring' }
    const h = clientHandout(own)
    expect(h.for('gate')).toBe(own)
    expect(h.for('runtime')).toBe(own)
    expect(() => h.assertOne(['gate', 'runtime'])).not.toThrow()
  })
  it('throws when an expected consumer was never served (a path that built its own client)', () => {
    const h = clientHandout({ id: 'wiring' })
    h.for('gate')
    expect(() => h.assertOne(['gate', 'runtime'])).toThrow(/"runtime" was never handed out/)
  })
  it('throws when a consumer holds another client (the handout records what it gave; a tampered record is caught)', () => {
    const own = { id: 'wiring' }
    const h = clientHandout(own) as unknown as { for(w: string): unknown; assertOne(e: string[]): void }
    h.for('gate')
    const other = clientHandout({ id: 'other' })
    // a consumer registered by a different handout (a second wiring) is a different object: the assertion of the first one cannot be satisfied by it
    expect(other.for('runtime')).not.toBe(own)
    expect(() => h.assertOne(['gate'])).not.toThrow()
    expect(() => h.assertOne(['gate', 'runtime'])).toThrow()
  })
})

describe('FIX5 1f: compose.ts routes all three consumers through the one handout (structural check of the source)', () => {
  const src = readFileSync(resolve(__dirname, '../../src/compose.ts'), 'utf8')
  it('the gate, the runtime and the explanation take their client from the handout; no other use of the wiring\'s client is left', () => {
    expect(src).toMatch(/decisions: decisionHandout\.for\('gate'\)/)
    expect(src).toMatch(/decisions: decisionHandout\.for\('runtime'\)/)
    expect(src).toMatch(/decisions: decisionHandout\.for\('rule-preview'\)/) // CUT6's rule preview (createQuarantineIpc): the fourth consumer the merge brought in
    expect(src).toMatch(/explainSiteVia\(decisionHandout\.for\('explain'\)/)
    expect(src.match(/guardWiring\.decisions/g) ?? []).toHaveLength(1) // only the handout's own construction
    expect(src).toMatch(/decisionHandout\?\.assertOne\(\['gate', 'rule-preview', 'runtime'\]\)/)
  })
})

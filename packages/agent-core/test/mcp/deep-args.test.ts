// SPDX-License-Identifier: AGPL-3.0-only
// A connector call is judged from its canonical arguments: the approval card, the approval's digest and the checks for card numbers, keys and copied page text.
// Whatever those do not see must not be sent.
import { describe, expect, it } from 'vitest'
import { canonicalArgs, MAX_ARG_DEPTH, nestsTooDeep, tooDeepToSend } from '../../src/mcp/connector-pins'

const nest = (levels: number, leaf: unknown): Record<string, unknown> => {
  let value: unknown = leaf
  for (let i = 0; i < levels; i++) value = { child: value }
  return value as Record<string, unknown>
}
const CARD = '4111 1111 1111 1111'

describe('nested connector arguments', () => {
  it('a value deep inside is in the digest text, in the checked values and in the shape', () => {
    const a = canonicalArgs(nest(30, `pay with ${CARD} today`))
    expect(a.json).toContain(CARD)
    expect(a.json).not.toContain('too deep')
    expect(a.values).toContain(`pay with ${CARD} today`)
    expect(a.shape).toBe('card')
  })

  it('two calls that differ only deep down do not share an approval', () => {
    expect(canonicalArgs(nest(30, 'send the report to Dana')).json).not.toBe(canonicalArgs(nest(30, 'send the report to everyone')).json)
  })

  it('everything that can be sent is visible: the limit is where sending stops', () => {
    expect(nestsTooDeep(nest(MAX_ARG_DEPTH, 'x'))).toBe(false)
    expect(canonicalArgs(nest(MAX_ARG_DEPTH, 'edge')).json).toContain('edge')
    expect(nestsTooDeep(nest(MAX_ARG_DEPTH + 1, 'x'))).toBe(true)
    expect(nestsTooDeep(nest(200_000, 'x'))).toBe(true)
    expect(nestsTooDeep({ list: [[['y']]] , gone: undefined })).toBe(false)
  })

  it('a call past the limit is answered "nothing was sent"', () => {
    expect(tooDeepToSend()).toMatchObject({ ok: false, delivery: 'not_sent' })
  })
})

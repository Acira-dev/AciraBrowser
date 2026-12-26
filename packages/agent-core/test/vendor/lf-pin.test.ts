// SPDX-License-Identifier: AGPL-3.0-only
// REDS3: the LF-normalised pin accepts a CRLF checkout of the upstream bytes and still fails on a real change of one byte.
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { lfBytes } from './lf'

const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
describe('REDS3: vendor pins are of the upstream (LF) content', () => {
  const upstream = Buffer.from('line one\nline two\n// code(1)\n', 'utf8')
  it('the same content with CRLF line ends has the same pin', () => {
    expect(sha(lfBytes(Buffer.from(upstream.toString('utf8').replace(/\n/g, '\r\n'), 'utf8')))).toBe(sha(upstream))
  })
  it('a real content change (one byte flipped) still fails the pin, with LF or CRLF line ends', () => {
    const flipped = Buffer.from(upstream)
    flipped[upstream.indexOf('c')] = 'd'.charCodeAt(0)
    expect(sha(lfBytes(flipped))).not.toBe(sha(upstream))
    expect(sha(lfBytes(Buffer.from(flipped.toString('utf8').replace(/\n/g, '\r\n'), 'utf8')))).not.toBe(sha(upstream))
  })
  it('a lone CR is content and a binary file is left alone', () => {
    expect(lfBytes(Buffer.from('a\rb\n')).toString()).toBe('a\rb\n')
    const bin = Buffer.from([0, 13, 10, 1])
    expect(lfBytes(bin).equals(bin)).toBe(true)
  })
})

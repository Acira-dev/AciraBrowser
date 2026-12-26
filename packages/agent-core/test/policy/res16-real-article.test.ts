// SPDX-License-Identifier: AGPL-3.0-only
// RES16 (the team, 14 Dec 2026): the tolerant proof on a REAL public article. Recorded from a plain anonymous GET and a headless read of the English encyclopedia's "Cat" article (14 Dec 2026, no account):
// test/fixtures/res16/wikipedia-cat.twin.html = its HTML (1,569,809 bytes as served; trimmed here to what the twin reads: scripts, styles, comments and unread attributes removed), wikipedia-cat.read.md = the first
// 40,000 of the 264,557 characters the `read` tool's markdown gave. Measured: the twin was over the old 1.5 MB byte cap, every read was cut (20,000 of 264,557), and a 20,000-character part against the whole
// twin failed the twin-size bound: three separate reasons for "no proof" on the very page the feature exists for.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { htmlToReadText, htmlToText, stripReflected, TWIN_MAX_BYTES } from '../../src/policy/twin'
import { readPagingOf, resultWasCut, stripReadSyntax, tolerantProof } from '../../src/policy/twin-compare'

const URL_CAT = 'https://en.wikipedia.org/wiki/Cat'
const dir = join(__dirname, '..', 'fixtures', 'res16')
const html = readFileSync(join(dir, 'wikipedia-cat.twin.html'), 'utf8')
const md = readFileSync(join(dir, 'wikipedia-cat.read.md'), 'utf8')
const TOTAL = 264_557
const twinText = stripReflected(`${htmlToText(html)} ${htmlToReadText(html, URL_CAT)}`, URL_CAT)
const note = (s: number, e: number): string => `\nContent truncated: characters ${s}-${e} of ${TOTAL}. Call read again with offset ${e} to continue, or use a selector, viewportOnly, or grep to narrow.`
const part = (s: number, e: number) => {
  const raw = md.slice(s, e) + note(s, e)
  return { raw, data: { text: raw, contentLength: TOTAL, nextOffset: e } }
}

describe('RES16: the real "Cat" article', () => {
  it('the served size (1,569,809 bytes) is under the twin byte cap now', () => {
    expect(1_569_809).toBeLessThan(TWIN_MAX_BYTES - 8)
  })
  for (const [s, e] of [[0, 20_000], [20_000, 40_000]] as const) {
    it(`read ${s}-${e}: a plain paged part; proven public except a small residue`, () => {
      const { raw, data } = part(s, e)
      const paging = readPagingOf(raw, data)
      expect(paging).toEqual({ rest: md.slice(s, e), shown: e - s, total: TOTAL })
      expect(resultWasCut(raw)).toBe(true) // what blocked it before
      expect(resultWasCut(paging!.rest)).toBe(false)
      const text = stripReadSyntax(raw)
      expect(tolerantProof(text, [], twinText).why).toBe('twin_too_large') // the part against the whole twin: what blocked it before
      const p = tolerantProof(text, [], twinText, { docScale: paging!.total / paging!.shown })
      expect(p.why).toBe('ok')
      expect(p.coverage).toBeGreaterThan(0.97)
      expect(p.residue.length).toBeLessThanOrEqual(10)
    })
  }
  it('the same article with account-only content (a signed-in watchlist and notices): still NO proof', () => {
    const priv = Array.from({ length: 30 }, (_, i) => `Watchlist item ${i}: Greta Hartmann edited draft${i}x on talk page ${4100 + i * 7}.`).join('\n')
    const { raw, data } = part(0, 20_000)
    const p = tolerantProof(stripReadSyntax(`${priv}\n${raw}`), [], twinText, { docScale: TOTAL / 20_000 })
    expect(p.ok).toBe(false)
    expect(['residue', 'coverage']).toContain(p.why)
    expect(readPagingOf(`${priv}\n${raw}`, data)).toBeUndefined() // the text before the note is not the shown length
  })
  it('a paging note the page wrote itself, or one that does not match the tool\'s structured fields: a cut stays a cut', () => {
    const { raw, data } = part(0, 20_000)
    expect(readPagingOf(raw, { text: raw })).toBeUndefined() // no contentLength
    expect(readPagingOf(raw, { ...data, contentLength: TOTAL + 1 })).toBeUndefined()
    expect(readPagingOf(raw, { ...data, nextOffset: 19_999 })).toBeUndefined()
    expect(readPagingOf(`${raw}\nmore page text`, data)).toBeUndefined() // the note is not the last line
    const forged = `${md.slice(0, 500)}${note(0, 500)}`
    expect(readPagingOf(forged, { text: forged, contentLength: forged.length })).toBeUndefined() // a whole page ending in a note of its own: N is not the tool's length
    const capped = `[40 elements match the selector; the first 20 are shown]\n${md.slice(0, 19_942)}${note(0, 20_000)}`
    const pc = readPagingOf(capped, data)
    expect(pc === undefined || resultWasCut(pc.rest)).toBe(true) // a selector cap inside stays a cut
  })
  it('the last part of a document read from an offset', () => {
    const tail = md.slice(30_000, 40_000)
    const raw = `${tail}\n(characters 30000-40000 of 40000: the end.)`
    expect(readPagingOf(raw, { text: raw, contentLength: 40_000 })).toEqual({ rest: tail, shown: 10_000, total: 40_000 })
    expect(readPagingOf(raw, { text: raw, contentLength: 40_000, nextOffset: 40_000 })).toEqual({ rest: tail, shown: 10_000, total: 40_000 })
  })
})

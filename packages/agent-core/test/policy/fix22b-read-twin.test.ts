// SPDX-License-Identifier: AGPL-3.0-only
// GUARD FIX22b item B: the pure pieces of the like-with-like comparison of the `read` output and the `act` diff (policy/twin.ts htmlToReadText, policy/twin-compare.ts stripReadSyntax / stripDiffGutters).
import { describe, expect, it } from 'vitest'
import { htmlToReadText } from '../../src/policy/twin'
import { compareToTwin, linesInTwin, stripDiffGutters, stripReadSyntax } from '../../src/policy/twin-compare'

const BASE = 'https://en.example.org/wiki/Lyon'
const WORDS = 'Lyon is the third-largest city of France and sits where two rivers meet and it counts about two million inhabitants in its large metropolitan area'

describe('htmlToReadText: the twin cut in the order the `read` markdown writes a link (text, then the resolved address)', () => {
  it('a link is its words and then its absolute, percent-encoded address', () => {
    const t = htmlToReadText('<p>the <a href="/wiki/Saône">Saône</a> river</p>', BASE)
    expect(t).toBe('the Saône https://en.example.org/wiki/Sa%C3%B4ne river')
  })
  it('relative, protocol-relative, fragment, query and base-element addresses resolve as the browser resolves them', () => {
    expect(htmlToReadText('<a href="#cite_note-1">[1]</a>', BASE)).toBe('[1] https://en.example.org/wiki/Lyon#cite_note-1')
    expect(htmlToReadText('<a href="//cdn.example.org/x?a=1&amp;b=2">x</a>', BASE)).toBe('x https://cdn.example.org/x?a=1&b=2')
    expect(htmlToReadText('<base href="https://other.example.org/dir/"><a href="p">p</a>', BASE)).toContain('https://other.example.org/dir/p')
  })
  it('the words of the nested tags and of the alt text stay; scripts, styles and comments do not', () => {
    const t = htmlToReadText('<script>secret()</script><!-- c --><a href="/x"><b>bold</b> <img alt="logo"></a>', BASE)
    expect(t).toContain('bold')
    expect(t).toContain('logo')
    expect(t).not.toContain('secret')
  })
  it('a javascript: link has no address; a malformed one has none either (never an exception)', () => {
    expect(htmlToReadText('<a href="javascript:void(0)">go</a>', BASE)).toBe('go')
    expect(() => htmlToReadText('<a href="http://[bad">go</a><a>no href</a>', BASE)).not.toThrow()
  })
  it('the markdown line of a page is covered by it, and a token the document lacks is not', () => {
    const html = `<p>${WORDS} <a href="/wiki/Saône">Saône</a> and the sea.</p>`
    const twin = `${WORDS} ${htmlToReadText(html, BASE)}`
    expect(compareToTwin(`${WORDS} [Saône](https://en.example.org/wiki/Sa%C3%B4ne) and the sea.`, twin, []).same).toBe(true)
    expect(compareToTwin(`${WORDS} [Saône](https://en.example.org/wiki/Sa%C3%B4ne?session=ab12cd34) and the sea.`, twin, []).same).toBe(false)
  })
})

describe('stripReadSyntax: the tool\'s own notes, only where the tool puts them', () => {
  const NOTE = 'Content truncated: characters 0-30000 of 52311. Call read again with offset 30000 to continue, or use a selector, viewportOnly, or grep to narrow.'
  it('the notes at the end are taken off; the page text is untouched', () => {
    expect(stripReadSyntax(`page text\n${NOTE}`)).toBe('page text')
    expect(stripReadSyntax('page text\n\n(2 piece(s) of text the person cannot see were left out of this page.)\n(characters 3-9 of 9: the end.)')).toBe('page text')
    expect(stripReadSyntax('page text\nContent truncated: characters 0-9 of 99. Call read again with offset 9 to continue, or pass pages:"N-M" to jump to other pages.')).toBe('page text')
  })
  it('a note-like line that is not the last line stays (it is page text)', () => {
    expect(stripReadSyntax(`${NOTE}\nmore page text`)).toContain('Content truncated')
    expect(stripReadSyntax(`page\n${NOTE}\nWelcome back Anna`)).toContain('Content truncated')
  })
  it('a note-like line with other words is not a note', () => {
    expect(stripReadSyntax('page\nContent truncated: characters 0-9 of 99. Call read again with offset 9 to continue, and your balance is 4120.')).toContain('balance')
  })
  it('the selector count is the first line; the "1. " list marker is the tool\'s, any other number is the page\'s', () => {
    expect(stripReadSyntax('[3 elements match the selector]\n\nitem')).toBe('\nitem')
    expect(stripReadSyntax('1. first\n  1. nested\n2. second\n12. twelfth')).toBe('first\n  nested\n2. second\n12. twelfth')
  })
})

describe('stripDiffGutters: the diff the `act` tool returns', () => {
  it('the gutters and the gap marker are taken off, the lines stay', () => {
    expect(stripDiffGutters('- [Page position: 0.0 pages above, 3.1 pages below]\n+ [Page position: 0.8 pages above, 2.3 pages below]\n…\n  - paragraph "x"')).toBe('[Page position: 0.0 pages above, 3.1 pages below]\n[Page position: 0.8 pages above, 2.3 pages below]\n- paragraph "x"')
    expect(stripDiffGutters('no change since last snapshot')).toBe('no change since last snapshot')
  })
})

describe('linesInTwin (R7-04): every returned piece is a contiguous run of the twin words', () => {
  const TWIN = 'the tower is one of the tallest buildings of the city. The city has Roman origins and historic districts. Two million people live in the area.'
  it('a run of the twin, a part of a line, a snapshot line with its role words', () => {
    expect(linesInTwin('one of the tallest buildings', TWIN)).toBe(true)
    expect(linesInTwin('  - paragraph "The city has Roman origins"', TWIN)).toBe(true)
    // RULED 11 Dec 2026 by the team (FIX28 brief, R8-03 / R8-04): a lone one- or two-word result line has no place in the twin (R8-04): the run of the twin is three words
    expect(linesInTwin('two million people', TWIN)).toBe(true)
    expect(linesInTwin('two million', TWIN)).toBe(false)
  })
  it('a line spliced from two places of the twin (every word and three-word window exists) is not', () => {
    expect(compareToTwin('buildings of the city has Roman origins', TWIN, [], { minWords: 0 }).same).toBe(true) // the strict checks alone let it pass
    expect(linesInTwin('buildings of the city has Roman origins', TWIN)).toBe(false)
  })
  it('a short line of the wrong words, a word the twin lacks, another string of the result that is not a run', () => {
    expect(linesInTwin('165 million', TWIN)).toBe(false)
    expect(linesInTwin('balance', TWIN)).toBe(false)
    expect(linesInTwin('two million people', TWIN, ['million people two'])).toBe(false)
  })
  it('an ellipsis cut-off piece must be the beginning of a run; no twin or an empty piece', () => {
    expect(linesInTwin('one of the tallest buildi...', TWIN)).toBe(true) // RULED 11 Dec 2026 by the team (FIX28 brief, R8-03 / R8-04): three words before the cut: a two-word piece is bound to its place (R8-04)
    expect(linesInTwin('one of the tallest xyz...', TWIN)).toBe(false)
    expect(linesInTwin('anything', '')).toBe(false)
    expect(linesInTwin('', TWIN)).toBe(true)
  })
})

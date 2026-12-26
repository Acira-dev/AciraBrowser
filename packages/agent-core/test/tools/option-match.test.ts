// EXEC5a item 1: option matching (Skyvern handler.py classify_option_match, custom-select.j2 rules), deterministic.
import { describe, expect, test } from 'vitest'
import { classifyOptionMatch, isNotAChoice, normalizeOption, otherRow, stemOption } from '../../src/tools/option-match'
import { cascadeLevels, parseDate, rowLike } from '../../src/tools/dropdown-watch'

describe('option matching', () => {
  test('normalisation and stemming', () => {
    expect(normalizeOption("  Children's   Books ")).toBe('childrens books')
    expect(stemOption('red shoes glass')).toBe('red shoe glass') // "glass" keeps its ss
  })
  test('exact beats stem beats containing; a word overlap is only reported', () => {
    expect(classifyOptionMatch('Blue', ['Red', 'Blue', 'Blues'])).toMatchObject({ index: 1, kind: 'exact' })
    expect(classifyOptionMatch('blue', ['Red', 'Blues'])).toMatchObject({ index: 1, kind: 'stem' })
    expect(classifyOptionMatch('canada', ['United States', 'Canada (CA)'])).toMatchObject({ index: 1, kind: 'fuzzy' })
    expect(classifyOptionMatch('Canada East', ['Canada West', 'Mexico'])).toMatchObject({ kind: 'overlap' }) // never chosen by the callers
  })
  test('two equal best rows are ambiguous, nothing is picked', () => {
    expect(classifyOptionMatch('red', ['Red wine', 'Red shirt'])).toMatchObject({ index: null, ambiguous: true })
    expect(classifyOptionMatch('red', ['Red', 'red'])).toMatchObject({ index: null, ambiguous: true, kind: 'exact' })
  })
  test('placeholder, loading and empty-result rows are not choices and never match', () => {
    for (const t of ['Please select', '-- Select --', 'Select an option', 'Loading...', 'Searching…', 'No results found', 'Load more results', 'Type to search', '']) expect(isNotAChoice(t)).toBe(true)
    for (const t of ['Selected items', 'Canada', 'Other']) expect(isNotAChoice(t)).toBe(false)
    expect(classifyOptionMatch('select', ['Please select', 'Loading...'])).toMatchObject({ index: null, kind: 'miss' })
  })
  test('"Other" is found only when it is the one such row', () => {
    expect(otherRow(['A', 'Other', 'B'])).toBe(1)
    expect(otherRow(['A', 'Other', 'None of the above'])).toBeNull()
    expect(otherRow(['A', 'B'])).toBeNull()
  })
})

describe('cascade path, dates and row nodes', () => {
  test('a path is split on " > " only (a lone ">" inside a word is not a path); at most 4 levels after the first', () => {
    expect(cascadeLevels('Electronics > Phones')).toEqual(['Electronics', 'Phones'])
    expect(cascadeLevels('a>b')).toEqual(['a>b'])
    expect(cascadeLevels('A > B > C > D > E > F')).toHaveLength(5)
  })
  test('dates: ISO and written month names, nothing guessed', () => {
    expect(parseDate('2027-05-12')).toEqual({ y: 2027, m: 4, d: 12 })
    expect(parseDate('12 May 2027')).toEqual({ y: 2027, m: 4, d: 12 })
    expect(parseDate('May 12, 2027')).toEqual({ y: 2027, m: 4, d: 12 })
    expect(parseDate('05/12/2027')).toBeUndefined() // ambiguous (day first or month first): never guessed
    expect(parseDate('Canada')).toBeUndefined()
    expect(parseDate('2027-13-40')).toBeUndefined()
  })
  test('what a picked node must be (decided from the browser DOM): option / li / row-classed div, never a button or a link', () => {
    expect(rowLike('LI', [])).toBe(true)
    expect(rowLike('DIV', ['class', 'select__option'])).toBe(true)
    expect(rowLike('DIV', ['role', 'option'])).toBe(true)
    expect(rowLike('DIV', ['class', 'wrapper'])).toBe(false)
    expect(rowLike('BUTTON', ['class', 'row'])).toBe(false)
    expect(rowLike('A', ['class', 'item'])).toBe(false)
  })
})

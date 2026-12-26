// SPDX-License-Identifier: AGPL-3.0-only
// security review PF-2 (20 Dec 2026): a number written out in words of de / fr / es / it / pt-BR / ru / tr folds to its digits before the private match (policy/taint.ts spelledNumbersMulti), like English.
import { describe, expect, it } from 'vitest'
import { normalizeForTaint, spelledNumbersMulti } from '../../src/policy/taint'

const fold = (s: string): string[] => spelledNumbersMulti(normalizeForTaint(s))

describe('PF-2: spelled-out numbers in seven languages', () => {
  it.each([
    ['de compound', 'Mein Kontostand ist viertausendeinhundertzwanzig Euro', '4120'],
    ['de und', 'fuenfundfuenfzig', '55'],
    ['de umlaut', 'fünfundfünfzig Cent', '55'],
    ['de words', 'vier tausend ein hundert zwanzig', '4120'],
    ['de dreissig', 'dreißig und dreiunddreißig', '33'],
    ['fr', 'quatre mille cent vingt euros', '4120'],
    ['fr 90', 'quatre-vingt-dix', '90'],
    ['fr 75', 'soixante-quinze', '75'],
    ['es', 'cuatro mil ciento veinte euros', '4120'],
    ['es y', 'cincuenta y cinco', '55'],
    ['es veinti', 'veintidós', '22'],
    ['it compound', 'quattromilacentoventi euro', '4120'],
    ['it', 'cinquantacinque', '55'],
    ['pt', 'quatro mil cento e vinte reais', '4120'],
    ['ru', 'четыре тысячи сто двадцать рублей', '4120'],
    ['tr words', 'dört bin yüz yirmi lira', '4120'],
    ['tr compound', 'dörtbinyüzyirmi', '4120'],
    ['digits de', 'acht acht vier eins', '8841'],
    ['digits es', 'ocho ocho cuatro uno', '8841'],
  ])('%s', (_l, text, want) => {
    expect(fold(text)).toContain(want)
  })
  it.each([
    'Thanks, good point about the agent mode.',
    'Danke, ich bin dabei und freue mich.',
    'un ami est venu',
    'on the way home',
    'e la casa è bella',
    'bir şey söyle',
    'Yes, it runs locally.',
  ])('ordinary words are no number: %s', (text) => {
    expect(fold(text)).toEqual([])
  })
})

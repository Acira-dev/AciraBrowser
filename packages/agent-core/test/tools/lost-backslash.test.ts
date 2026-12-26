// JOB0 W3: a regular expression that lost its backslashes (`/d(?:[ -]?d){12,18}/` instead of `/\d(?:[ -]?\d){12,18}/`) hid nothing: card-like file names were shown.
// One behaviour test for the damaged line, and a source guard that fails on the same kind of damage anywhere in src/ (a regex literal with a bare d{n}, s+, s*).
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { CARD_LOOKING } from '../../src/tools/download-evidence'

describe('download-evidence CARD_LOOKING (JOB0 W3)', () => {
  test.each([
    ['4111111111111111.pdf', true],
    ['invoice 4111 1111 1111 1111.pdf', true],
    ['4111-1111-1111-1111', true],
    ['order 1234567890123.csv', true],
    ['report.pdf', false],
    ['dddddddddddddd.txt', false], // the damaged regex matched the LETTER d
    ['statement 2024-03.pdf', false],
    ['12345.pdf', false],
  ])('%s -> card-like %s', (name, expected) => {
    expect(CARD_LOOKING.test(name)).toBe(expected)
  })
})

const walk = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.(ts|tsx)$/.test(name)) out.push(p)
  }
  return out
}

// regex literals only (after ( , = : ! & | ? { } ; return); each damage signature is something a real regex almost never says
const LITERAL = /(^|[(,=:!&|?{};[]|\breturn)\s*(\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[gimsuyd]*)/g
const DAMAGE: Array<[string, RegExp]> = [
  ['bare d{n}', /(?<![\\\w[])d\{\d/],
  ['bare (?:[ -]?d', /\(\?:\[ ?-\]\?d/],
  ['bare s+ / w+', /(?<![\\\w[])[sw]\+/],
  ['bare s* / w*', /(?<![\\\w[])[sw]\*/],
]

describe('source guard: no regex literal in src/ lost its backslashes (JOB0 W3)', () => {
  test('the damage signatures match nothing', () => {
    const root = join(__dirname, '..', '..', 'src')
    const hits: string[] = []
    for (const file of walk(root)) {
      readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .forEach((line, i) => {
          if (/^\s*(\/\/|\*)/.test(line)) return
          LITERAL.lastIndex = 0
          let m: RegExpExecArray | null
          while ((m = LITERAL.exec(line))) {
            const bad = DAMAGE.find(([, re]) => re.test(m![2]))
            if (bad) hits.push(`${file.slice(root.length)}:${i + 1} [${bad[0]}] ${m[2].slice(0, 80)}`)
          }
        })
    }
    expect(hits).toEqual([])
  })

  test('the guard itself catches the original damage', () => {
    const damaged = '/d(?:[ -]?d){12,18}/'
    expect(DAMAGE.some(([, re]) => re.test(damaged))).toBe(true)
    expect(DAMAGE.some(([, re]) => re.test('/s+/'))).toBe(true)
    expect(DAMAGE.some(([, re]) => re.test(String.raw`/\d(?:[ -]?\d){12,18}/`))).toBe(false)
  })
})

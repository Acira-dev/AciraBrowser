// SPDX-License-Identifier: AGPL-3.0-only
// The panel's copy of the stop phrases must be the core's list, word for word (the panel keeps such a sentence out of the waiting tray, the core stops the run).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isStopPhrase, POLITE_WORDS, STOP_WORDS } from './stopPhrases'

const core = readFileSync(resolve(__dirname, '../../../../packages/agent-core/src/runtime/stop-phrases.ts'), 'utf8')
const listOf = (src: string, name: string): string[] => {
  const start = src.indexOf(`export const ${name}`)
  const body = src.slice(src.indexOf('[', start) + 1, src.indexOf('\n]', start))
  const out: string[] = []
  for (const line of body.split('\n')) if (!line.trim().startsWith('//')) for (const m of line.matchAll(/'([^']*)'|"([^"]*)"/g)) out.push(m[1] ?? m[2] ?? '')
  return out
}

describe('the panel\'s stop phrases are the core\'s', () => {
  it('same words, same polite words', () => {
    expect(STOP_WORDS.length).toBeGreaterThan(80)
    expect(listOf(core, 'STOP_WORDS')).toEqual([...STOP_WORDS])
    expect(listOf(core, 'POLITE_WORDS')).toEqual([...POLITE_WORDS])
  })
  it('matches the whole message only', () => {
    expect(isStopPhrase('stop please')).toBe(true)
    expect(isStopPhrase('stop at the cart')).toBe(false)
  })
})

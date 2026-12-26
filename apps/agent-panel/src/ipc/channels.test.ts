// SPDX-License-Identifier: AGPL-3.0-only
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { INVOKE_NAMES } from './client'

const srcDir = path.resolve(__dirname, '..')
const contractsPath = path.resolve(srcDir, '../../../packages/agent-core/src/contracts.ts')

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap(f => {
    const p = path.join(dir, f)
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(p) ? [p] : []
  })
}

describe('IPC channel mirror', () => {
  it('matches IPC_INVOKE in contracts.ts exactly (no drift)', () => {
    const src = readFileSync(contractsPath, 'utf8')
    const block = /export const IPC_INVOKE = \[([\s\S]*?)\] as const/.exec(src)![1]!
    const names = [...block.matchAll(/'([^']+)'/g)].map(m => m[1])
    expect([...INVOKE_NAMES].sort()).toEqual([...names].sort())
  })
})

// the one value the panel takes from the core: the function that shows hidden characters, a pure module with no imports of its own (the chat channels and the runtime use the same one, so a card never shows less than is sent)
const PURE = /agent-core\/src\/runtime\/visible-text$/

describe('contracts are imported as types only', () => {
  it('no source file imports runtime values from agent-core or @contracts', () => {
    const offenders: string[] = []
    for (const file of walk(srcDir)) {
      if (file.endsWith('.test.ts') || file.endsWith('.test.tsx')) continue
      const text = readFileSync(file, 'utf8')
      for (const m of text.matchAll(/^\s*import\s+(?!type\b)([^'"]*?)\s+from\s+['"]([^'"]+)['"]/gm)) {
        if (PURE.test(m[2]!) && !/^\s*import\b/m.test(readFileSync(path.resolve(path.dirname(file), m[2]! + '.ts'), 'utf8'))) continue
        if (/@contracts|agent-core/.test(m[2]!)) offenders.push(`${path.relative(srcDir, file)}: ${m[0].trim()}`)
      }
    }
    expect(offenders).toEqual([])
  })
})

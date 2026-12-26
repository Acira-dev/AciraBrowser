// SPDX-License-Identifier: AGPL-3.0-only
// UI pass (settings area): the lines under "Secrets" and "Where Acira itself connects" had no colour, so they were pure white next to the grey body text of every other page.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('Recordings & privacy lists', () => {
  it('a list line is the quiet body colour, its bold part the strong one', () => {
    const css = readFileSync(path.resolve(__dirname, 'leaves.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).toMatch(/\.lv-list\s*\{[^}]*color:\s*var\(--text-2\)/)
    expect(css).toMatch(/\.lv-list strong\s*\{[^}]*color:\s*var\(--text-1\)/)
  })
})

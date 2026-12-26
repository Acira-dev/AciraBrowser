// SPDX-License-Identifier: AGPL-3.0-only
// DSNB4 3: the replay step list: numbers (times) right-aligned with tabular figures, the status as a small chip, red only for an error or a block.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('./replay.css', import.meta.url), 'utf8')
const rule = (sel: string): string => { const m = new RegExp(`^${sel.replace(/[.[\]"=]/g, '\\$&')} \\{([^}]*)\\}`, 'm').exec(css); return m ? m[1]! : '' }

describe('DSNB4 3: replay step list', () => {
  it('the number column is right-aligned with tabular figures', () => {
    const r = rule('.rp-row-time')
    expect(r).toMatch(/text-align: right/)
    expect(r).toMatch(/font-variant-numeric: tabular-nums/)
  })
  it('the status is a chip in the browser well tint; ordinary states are never red, only tone danger is', () => {
    const r = rule('.rp-row-note')
    expect(r).toMatch(/border-radius: 4px/)
    expect(r).toMatch(/background: var\(--ip-well/)
    expect(r).not.toMatch(/danger/)
    expect(rule('.rp-row-note[data-tone="amber"]')).not.toMatch(/danger/)
    expect(rule('.rp-row-note[data-tone="danger"]')).toMatch(/color: var\(--danger\)/)
  })
})

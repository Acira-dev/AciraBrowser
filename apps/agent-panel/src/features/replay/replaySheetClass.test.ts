// SPDX-License-Identifier: AGPL-3.0-only
// review D14: the Replay sheet's look hung on its label (aria-label="Replay"), which is translated ("Wiedergabe"): in the 12 other languages it was a different, smaller sheet. It hangs on a
// class now, and the host gives the sheet that class whatever the language.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(join(__dirname, p), 'utf8')
describe('the Replay sheet is the same sheet in every language', () => {
  it('no style is keyed on a label; the host names the sheet by its class', () => {
    expect(read('replay.css')).not.toMatch(/aria-label\s*=/)
    expect(read('replay.css')).toMatch(/\.ap-sheet\.ap-replay-sheet \{ position: fixed; inset: 0;/)
    expect(read('../../app/App.tsx')).toMatch(/className="ap-sheet ap-replay-sheet"/)
  })
})

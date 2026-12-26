// BUILD 36: "Press Esc again to stop" takes its own line in a narrow pane (the side chat), so the AI and mode labels keep their words; in a wide pane it stays in the row
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(join(__dirname, 'composer.css'), 'utf8')
describe('the Esc hint in the composer row', () => {
  it('only a narrow pane wraps the row and gives the hint its own line; the hint is in the row otherwise', () => {
    expect(css).toMatch(/@media \(max-width: 700px\) \{\s+\.ap-composer__row:has\(> \.ap-composer__hint\) \{ flex-wrap: wrap; row-gap: 2px; \}\s+\.ap-composer__row > \.ap-composer__hint \{ order: 1; flex: 0 0 100%; padding: 0 6px 2px; text-align: end; \}\s+\.ap-composer__row:has\(> \.ap-composer__hint\) > \.ap-composer__opens \{ flex-shrink: 0; \}\s+\}/)
    expect(css).toMatch(/^\.ap-composer__hint \{ flex: none;/m)
  })
})

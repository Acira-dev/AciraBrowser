// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-RULES r3: the wide Rules dialog sits ABOVE its own scrim. A real-app pixel check found the dialog dimmed by the scrim (light theme: rgb 198 instead of 254): the base
// `.ap-sheet { z-index: 20 }` comes later in the cascade than a one-class `.ap-rules-sheet { z-index: 36 }`, so the dialog (20) sat under the scrim (35). Cascade order cannot be seen in
// jsdom, so this reads the source of the stylesheet: the dialog's z-index rule must have the same weight as `.ap-sheet` or more, and be above the scrim's.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(join(__dirname, 'rulesSheet.css'), 'utf8')

describe('the wide Rules dialog', () => {
  it('its z-index rule is two classes (it beats the base .ap-sheet whatever the order)', () => {
    expect(Number(/^\.ap-rules-sheet\.ap-sheet \{ z-index: (\d+);/m.exec(css)?.[1])).toBeGreaterThan(20)
    expect(css).not.toMatch(/^\.ap-rules-sheet \{ z-index/m) // the one-class form loses to `.ap-sheet`
  })
  it('hunt 4 D37: no dark layer; it stands over the chat just above the message box (placed by RulesSheet.tsx), centred when it cannot be placed', () => {
    expect(css).not.toMatch(/\.ap-rules-scrim \{ display: block/)
    expect(css).toMatch(/\.ap-rules-sheet\.ap-sheet \{ position: fixed; inset: auto auto var\(--rs-bottom, 50%\) var\(--rs-x, 50%\); translate: -50% var\(--rs-shift, 50%\);/)
    expect(css).not.toMatch(/\.ap-rules-sheet\.ap-sheet \{ position: fixed;[^}]*animation: ap-pop-in/) // it comes out of its key (ui/topMenu.ts openFrom), not out of its own middle
  })
})

// A2-02 (the design audit of 25 Dec): the sheet was the soft glass (black at 16 %, white at 22 %) over a chat that stayed drawn: the greeting lay on "No rules for this chat yet", the starters on the
// switch's words, the box's own keys under the last lines. A plate that lies on words is solid, and what it lies on steps back to nothing, as under a menu of the top line.
describe('nothing under the open Rules sheet can be read', () => {
  const rule = /\.au\[data-glass\] \.ap-rules-sheet\.ap-sheet \{([^}]*)\}/.exec(css)?.[1] ?? ''
  it('on glass its plate is solid, with no live blur, and it is the tone its glass showed at rest: the soft glass over the pane beside a page, the message box\'s own step in the full chat (never the grey of --au-glass-solid)', () => {
    expect(rule).toContain('background: var(--ap-flat);')
    expect(rule).toContain('-webkit-backdrop-filter: none; backdrop-filter: none;')
    expect(rule).not.toMatch(/var\(--au-glass(?:-filter|-solid)?\)/)
    expect(css).toContain('.au[data-glass] .ap-app[data-surface="page"] .ap-rules-sheet.ap-sheet { background: var(--ap-step); }')
  })
  it('the chat, its box and the line of another chat step back under it for as long as it is open (ui/stepBack.ts: one rule with the top line menus)', () => {
    const view = readFileSync(join(__dirname, 'RulesSheet.tsx'), 'utf8'), look = readFileSync(join(__dirname, '..', '..', 'ui', 'look.css'), 'utf8')
    expect(view).toContain("useHeadMenu('menu', !!chatId)")
    expect(look).toContain('.ap-app[data-head-open] :is(.ap-chat__body, .ap-dock, .ap-needs) { opacity: 0; }')
  })
})

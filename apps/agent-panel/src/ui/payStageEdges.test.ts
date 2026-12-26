// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// The page picture behind a money question (chat/PayStage.tsx, look.css): soft on every side, and its card has no edge of its own (soft glass, no slab, no rim).
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const look = readFileSync(path.resolve(__dirname, 'look.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const rulesFor = (sel: string) => [...look.matchAll(/(^|\n)([^{}\n]*\.ap-stage) \{([^}]*)\}/g)].filter(m => m[2]!.trim() === sel).map(m => m[3]!)
const SIDES = 'linear-gradient(to right, transparent, black 72px, black calc(100% - 72px), transparent)'
const VERT = 'linear-gradient(to bottom, transparent, black 72px, black 52%, transparent 88%)'

describe('the stage picture fades out on all four sides, in every look, under ONE shared mask', () => {
  it('the base rule carries the mask: top, bottom (gone before the box) and both sides, intersected', () => {
    const rules = rulesFor('.ap-stage')
    expect(rules.length, 'the rule exists').toBe(1)
    const r = rules[0]!
    expect(r).toContain(`mask: ${VERT}, ${SIDES};`)
    expect(r).toMatch(/mask-composite: intersect;/)
    expect(r).toMatch(/-webkit-mask-composite: source-in;/)
    expect(r, 'no blur filter').not.toMatch(/filter:/)
  })
  it('no look overrides it: Dark, Light and Glass all wear the base mask (a Light picture running down to the box turned the box yellow)', () => {
    for (const m of look.matchAll(/(^|\n)([^{}\n]*\.ap-stage) \{([^}]*)\}/g)) {
      if (m[2]!.trim() === '.ap-stage') continue
      expect(m[3], m[2]).not.toMatch(/mask/)
    }
  })
  it('no extra element for it: the sides are not painted by a second box', () => {
    expect(look).not.toMatch(/\.ap-stage::before/)
    expect(look).not.toMatch(/\.ap-stage[^{]*\{[^}]*(border|outline|box-shadow)\b/)
  })
})

describe('a waiting question inside the message box has no rim of its own at rest, and its keyboard ring follows the box\'s round corners', () => {
  const design = readFileSync(path.resolve(__dirname, 'premium/design.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const wait = readFileSync(path.resolve(__dirname, 'r101-wait.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  it('the ring is a square .5px inset shadow on ::after (the source of the 1 px line the round edge clipped)', () => {
    expect(wait).toMatch(/\.ap-ask\[data-waiting\][^{]*::after \{[^}]*border-radius: inherit;[^}]*box-shadow: inset 0 0 0 \.5px var\(--ap-wait-rim\)/)
  })
  it('in the box the rim at rest is transparent (the box is the surface), no shadow', () => {
    expect(design).toMatch(/\.app\.app \.ap-dock \.ap-ask\[data-waiting\] \{ --ap-wait-rim: transparent; --ap-wait-near: transparent; --ap-wait-far: transparent; box-shadow: none; \}/)
    expect(design).not.toMatch(/\.ap-dock \.ap-ask\[data-waiting\] \{[^}]*--ap-wait-rim: rgb/)
  })
  it('the unit takes the box\'s radius, so the ring (radius: inherit) is whole at the corners, also the accent ring of the keyboard', () => {
    expect(design).toMatch(/\.app\.app \.ap-dock \.au-box__in\.ap-ask \{ border-radius: inherit; \}/)
    expect(design).toMatch(/\.ap-dock \.ap-ask\[data-waiting\]:has\(> \.ap-approval:focus-visible\) \{ --ap-wait-rim: var\(--accent\); \}/)
  })
  it('the cards for outside agents and accounts keep their own rim, they have their own radius', () => {
    const cards = readFileSync(path.resolve(__dirname, 'premium/cards.css'), 'utf8')
    expect(cards).toMatch(/\.ap-card\.ap-dcard[^{]*\{ border-radius: 8px;/)
    expect(design).not.toMatch(/\.ap-dcard[^{]*\{[^}]*--ap-wait-rim: transparent/)
  })
})

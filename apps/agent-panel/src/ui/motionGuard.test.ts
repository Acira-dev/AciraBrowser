// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// The motion of the agent's box (MOTION.md, 21 Dec 2026): the window and its opposite are exact, everything runs on one curve, and only what the compositor can move is animated.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { cut, DUR, EZ, hole, type Rect } from '@browser/features/agent-ui/motion'

const rect = (l: number, t: number, w: number, h: number): Rect => ({ l, t, w, h, r: l + w, b: t + h })
const code = (f: string) => readFileSync(path.resolve(__dirname, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
const motion = code('../../../../src/features/agent-ui/motion.ts'), box = code('../chat/Box.tsx')

describe('the window a menu opens as', () => {
  it('is the pressed button at first and the whole box at the end; the old content is what it leaves out', () => {
    const part = rect(10, 100, 400, 200), button = rect(30, 280, 38, 38)
    expect(cut(part, part, 24)).toBe('inset(calc(100% - 200px) 0px 0px 0px round 24px)') // from its foot, which stands still: a part that grows meanwhile does not move the window
    expect(cut(part, button, 12)).toBe('inset(calc(100% - 20px) 342px -18px 20px round 12px)')
    expect(hole(part, button)).toContain('20.0px 180.0px, 58.0px 180.0px, 58.0px 218.0px, 20.0px 218.0px')
    expect(hole(part, button).startsWith('polygon(evenodd, ')).toBe(true)
  })
})
describe('one movement', () => {
  it('one curve and one length, for the box, the chat and what is inside', () => {
    expect(EZ).toBe('cubic-bezier(.32, .72, 0, 1)'); expect(DUR).toBe(460)
    expect(box.match(/duration: DUR \* pace\(\), easing: EZ/g)).toHaveLength(3)
  })
  it('no two texts are read through each other: the pill and the window that cross the words are solid, the pill leaves its button, a new line stays behind the box', () => {
    const css = code('../../../../src/features/agent-ui/parts.css')
    for (const s of ['.au-slide__plate[data-solid]', '.au-seed__w']) expect(css.slice(css.indexOf(`${s} {`)).split('}')[0], s).toContain('var(--au-solid)')
    expect(motion).toMatch(/chip\.animate\(back \? \[\{ opacity: 0 \}/)
    expect(box).toMatch(/view\.animate\(\[\{ clipPath: `inset\(0 0 /)
    expect(code('../chat/rise.ts')).toMatch(/behind\(el\); glide\(lane, by\)/)
  })
  it('what leaves is lifted out of the box whatever its own rule says: an ask card is `position: relative`, and its copy pushed the message field out of sight while it left', () => {
    expect(motion).toMatch(/Object\.assign\(copy\.style, \{ position: 'absolute',/)
  })
  it('nothing repeats and nothing listens after the press', () => {
    expect(motion).not.toMatch(/setInterval|iterations|Infinity|addEventListener|Observer/)
  })
  it('only the box itself changes its size: everything else is transform, opacity and clip-path', () => {
    expect(motion).not.toMatch(/animate\([^)]*(height|width|top|left):/)
    expect(box.match(/animate\(\[\{ height:/g)).toHaveLength(1)
  })
})

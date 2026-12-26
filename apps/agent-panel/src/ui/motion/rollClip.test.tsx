// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 14.10 (an earlier pass): a rolling digit moved its own clipping box, so the new digit showed a full line below the clock ("0:1" over a "1") until it landed.
import { readFileSync } from 'node:fs'
import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('./c-motion', async (orig) => ({ ...(await orig<typeof import('./c-motion')>()), cMotionAllowed: () => true }))
import { RollText } from './c-Roll'

describe('a rolling digit', () => {
  it('rolls inside a box that stays still and clips it', () => {
    const r = render(<RollText text="0:10" />)
    r.rerender(<RollText text="0:11" />)
    expect(r.container.textContent).toBe('0:11')
    const box = r.container.querySelector('.ap-roll__d')!
    expect(box.querySelector(':scope > .ap-roll__n')!.textContent).toBe('1')
    const css = readFileSync('src/ui/motion/c-roll.css', 'utf8')
    const rule = (sel: string) => css.split('\n').find(l => l.startsWith(sel + ' {')) ?? ''
    expect(rule('.ap-roll__d')).toMatch(/overflow: hidden/)
    expect(rule('.ap-roll__d')).not.toMatch(/animation/)
    expect(rule('.ap-roll__n')).toMatch(/animation: ap-roll-in/)
  })
})

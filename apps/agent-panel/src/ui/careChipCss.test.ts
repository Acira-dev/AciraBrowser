// SPDX-License-Identifier: AGPL-3.0-only
// B15: the chips of an old chat wait for the chat's own choice. 'wait' hides at once (also when the chip stays mounted while the person switches from one chat to another: the old chat's word never fades out next to the new one);
// only 'in' fades, and reduced motion and the browser's Off take the fade away. The style after the change decides a transition, so the transition stands on 'in' alone.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const look = readFileSync(path.resolve(__dirname, 'look.css'), 'utf8')
const rule = (selector: string): string => new RegExp(`${selector.replace(/[[\]().*+?^$|{}]/g, '\\$&')} \\{([^}]*)\\}`).exec(look)?.[1] ?? ''

describe('the care chips: hide at once, fade in', () => {
  it('waiting hides at once and has no transition; no [data-care] rule carries one (the fade is played by useCareFade on the agent\'s curve, because a CSS transition did not start in the real run)', () => {
    expect(rule(".ap-mode[data-care='wait'], .ap-aibtn[data-care='wait']")).toMatch(/opacity: 0/)
    expect(rule(".ap-mode[data-care='wait'], .ap-aibtn[data-care='wait']")).not.toMatch(/transition/)
    expect(look).not.toMatch(/\.ap-mode\[data-care[^{]*\{[^}]*transition/)
    expect(look).not.toMatch(/\.ap-aibtn\[data-care[^{]*\{[^}]*transition/)
    expect(look).not.toMatch(/\[data-care[^{]*\{[^}]*animation/)
  })
})

// SPDX-License-Identifier: AGPL-3.0-only
// 14.10 (an earlier pass): the live line's words are an inline span (RollText > ShimmerText), which never draws an ellipsis: the block around them cut a long
// line mid-word, and the busy line ("... service is busy right now. QA mock r"), meant to wrap, was held on one line by a stronger design rule.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')

describe('the live line fits its words', () => {
  it('the block around the words ends a long line with an ellipsis', () => {
    expect(css('./motion/a-motion.css')).toMatch(/\.a-roll__in \{ overflow: hidden; text-overflow: ellipsis; white-space: nowrap; \}/)
  })
})

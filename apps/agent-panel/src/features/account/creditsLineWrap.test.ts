// SPDX-License-Identifier: AGPL-3.0-only
// DSNB3 04 (RULED 14 Dec 2026, the team, from the browser line's real-app pass): the account popover's credits lines are sentences: in a longer language (German: "... Credits verbraucht · wird am ... zurückgesetzt")
// they wrap inside the popover's 260 px instead of running out of it. Measured in a real Chromium page for all 13 languages (every line fits; before the rule all 13 overflowed with the longest figures).
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(process.cwd(), '../..')
const css = readFileSync(resolve(root, 'apps/agent-panel/src/features/account/account.css'), 'utf8').replace(/\r\n/g, '\n')

describe('DSNB3 04: the account popover\'s credits lines wrap', () => {
  it('every direct child of a credits block (the line, the AI\'s limit, the explain link) takes normal white space, wraps anywhere and never exceeds the popover', () => {
    expect(css).toMatch(/\.ap-acc-chip__credits > \* \{ max-width: 100%; white-space: normal; overflow-wrap: anywhere; \}/)
    expect(css).toMatch(/\.ap-acc-chip__menu \{ width: 260px; \}/)
  })
  it('the lines exist in all 13 languages (the German one is the long one: a formal "Sie" text that must wrap, not be shortened away)', () => {
    const dir = resolve(root, 'src/i18n')
    const files = readdirSync(dir).filter(f => /^[a-z]{2}(-[A-Za-z]+)?\.json$/.test(f))
    expect(files.length).toBe(13)
    for (const f of files) {
      const j = JSON.parse(readFileSync(resolve(dir, f), 'utf8')) as Record<string, string>
      for (const p of ['{used}', '{limit}', '{date}']) expect(j['pn.credits.used'], f + ' ' + p).toContain(p) // word order differs by language (Hindi puts the limit first)
      for (const p of ['{used}', '{limit}']) expect(j['pn.credits.usedNoDate'], f + ' ' + p).toContain(p)
    }
  })
})

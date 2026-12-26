// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13: in a finished task the rows (helpers, Worked for, Rules, Tabs used) are ONE group: the notice lines (a helper that was blocked, a page that tried to give orders, the stop line) come after it, not between its rows.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('DSNB13: the notice lines of a finished task are not inside its group of rows', () => {
  it('"Tabs used" is drawn right after the rules row, before the notice lines', () => {
    const s = readFileSync(path.join(__dirname, 'RunBlock.tsx'), 'utf8')
    const at = (re: RegExp) => s.search(re)
    expect(at(/<RaisedCards /)).toBeGreaterThan(0)
    expect(at(/<pagesFeature\.PagesUsed /)).toBeGreaterThan(at(/<RaisedCards /))
    for (const notice of [/<HelpersBlocked /, /<InjectionBlocked /, /<TaskStopLine /, /<StoppedLine /]) expect(at(notice)).toBeGreaterThan(at(/<pagesFeature\.PagesUsed /))
  })
})

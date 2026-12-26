// SPDX-License-Identifier: AGPL-3.0-only
// R101 land (founder, 22 Nov: the panel notice's information icon "literally flying up", "the same thing is happening in a ton of other notifications ... one core issue"): ONE rule for every
// "icon + text" notice of the agent UI: the icon is centred on the text block, whatever its number of lines, and the text wraps instead of being cut to one line. The surfaces: the panel's toast
// (the browser's .t-toast anatomy, r101.css) and the Connect component's status line (.cai-status, connect-ai.css; also used by the browser's own setup card). /notices101.html shows both in both themes.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const here = import.meta.dirname
const r101 = readFileSync(path.join(here, 'r101.css'), 'utf8')
const connect = readFileSync(path.join(here, '..', '..', '..', '..', 'src', 'features', 'connect-ai', 'connect-ai.css'), 'utf8')
/** The declarations of every rule with exactly this selector, joined (a selector is styled in more than one place). */
const rule = (css: string, selector: string): string => [...css.matchAll(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`, 'g'))].map(m => m[1]).join(' ')

describe('icon + text notices centre their icon on the text block', () => {
  it('the panel toast: the card centres its items, the icon slot is not pinned to the top, the text wraps (never cut to one line)', () => {
    expect(rule(r101, '.app .ap-toast-wrap > .t-toast')).toMatch(/align-items:\s*center/)
    expect(rule(r101, '.app .ap-toast-wrap .t-lead')).toMatch(/align-self:\s*center/)
    expect(r101).not.toMatch(/\.t-lead\s*\{[^}]*align-self:\s*flex-start/)
    expect(rule(r101, '.app .ap-toast-wrap > .t-toast .t-text')).toMatch(/white-space:\s*normal/)
    expect(rule(r101, '.app .ap-toast-wrap .toast-action, .app .ap-toast-wrap .t-actions')).toMatch(/white-space:\s*nowrap/) // the action stays on one line
  })

  it('the Connect status line: the same rule (the check / warning icon is centred, not pinned to the first line with a 1px nudge)', () => {
    expect(rule(connect, '.cai-status')).toMatch(/align-items:\s*center/)
    expect(rule(connect, '.cai-status')).not.toMatch(/align-items:\s*start/)
    expect(rule(connect, '.cai-status .cai-check, .cai-status .ed-editor-icon')).toMatch(/margin-top:\s*0/)
  })
})

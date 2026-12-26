// SPDX-License-Identifier: AGPL-3.0-only
// LEFT2 item 2: typing "sign out" / "log out" / "account" in the Settings search surfaces the agent's account section (Plan and usage holds Sign out).
import { describe, expect, it } from 'vitest'
import { aciraIndexEntries } from '@browser/features/acira-rows/settingsIndex'

const hit = (q: string) => aciraIndexEntries().filter(e => [e.title, e.description, ...e.aliases].some(w => w.toLowerCase().includes(q)))
describe('Settings search finds the agent account', () => {
  for (const q of ['sign out', 'log out', 'logout', 'account']) it(`"${q}" finds Plan and usage (the section with Sign out)`, () => {
    // RULED 13 Dec 2026 (the team, ACCT-ID5): "sign out" / "log out" lead through their own row "Sign out of Acira"; the requirement is the section they open (the one that holds Sign out), not the row's title
    expect(hit(q).some(e => (e.title === 'Plan and usage' || e.title === 'Sign out of Acira') && e.anchor === 'settings-section-plan')).toBe(true)
  })
})

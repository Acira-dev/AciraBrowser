// SPDX-License-Identifier: AGPL-3.0-only
// VAULT4: "Last used" in the sign-in list also works for a site whose origin carries a port (the activity log names the host only).
import { describe, expect, it } from 'vitest'
import { buildRows, normalizeUses } from './signins-model'

describe('sign-in list: last used', () => {
  it('a grant on an origin with a port shows the use the log recorded for the host', () => {
    const NOW = 1_800_000_000_000
    const rules = { rules: [{ id: 'r1', layer: 'user', scope: 'website', origin: 'http://acme-fx.test:5555', actionClass: 'mail_code_fill', decision: 'allow', expiresAt: NOW + 86_400_000 }] }
    const uses = normalizeUses({ entries: [{ id: 'a1', at: NOW - 60_000, site: 'acme-fx.test', taskTitle: 'Sign up', vaultUse: { what: 'mail_code', how: 'grant' } }] })
    const rows = buildRows(rules, uses, NOW)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.lastUsed).toBe(NOW - 60_000)
  })
})

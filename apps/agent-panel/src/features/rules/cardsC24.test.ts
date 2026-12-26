// SPDX-License-Identifier: AGPL-3.0-only
// C24 (agent UI pass): "Reading..." on the Add-a-rule button and the lock's label on the site rules are catalog words.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('C24: no English left in two small spots of the Rules page', () => {
  it('Add rule says Reading… from the catalog', () => { expect(readFileSync(new URL('./AddRule.tsx', import.meta.url), 'utf8')).not.toMatch(/'Reading\.\.\.'/) })
  it('the lock has a translated label', () => { expect(readFileSync(new URL('./SitePosture.tsx', import.meta.url), 'utf8')).not.toMatch(/aria-label="locked"/) })
})

// SPDX-License-Identifier: AGPL-3.0-only
// UI pass (settings area): the panel draws catalog text as text, so "Settings &gt; Shortcuts" showed the characters &gt; on Help & shortcuts. No panel message holds an HTML entity, in any language.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = path.resolve(__dirname, '..', '..', '..', '..', 'src', 'i18n')
describe('catalog text has no HTML entities', () => {
  it('no pn.* message holds &gt; &lt; &amp; or &quot;', () => {
    const bad: string[] = []
    for (const file of readdirSync(dir).filter(f => f.endsWith('.json') && f !== 'converted.json')) {
      const cat = JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as Record<string, string>
      for (const [id, text] of Object.entries(cat)) if (id.startsWith('pn.') && /&(gt|lt|amp|quot|#\d+);/.test(text)) bad.push(`${file} ${id}`)
    }
    expect(bad).toEqual([])
  })
})

// SPDX-License-Identifier: AGPL-3.0-only
// UI pass (settings area): a connector's Details sheet put the logo at the left edge and the name at the right edge (`.ap-card__head` spaces its children apart); the sheet head keeps them together.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('connector sheet head', () => {
  it('starts at the left: the logo and the name sit together', () => {
    const css = readFileSync(path.resolve(__dirname, 'connectors.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).toMatch(/\.ap-conn__sheethead\.ap-card__head\s*\{[^}]*justify-content:\s*flex-start/)
  })
})

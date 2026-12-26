// SPDX-License-Identifier: AGPL-3.0-only
// The agent keeps its own copy of the browser's public top-sites list (it must not import browser-owned code). This proves the copy is the browser's list, byte for byte. In the agent-only export the browser's file is
// not there, so the export drops this test (it reaches outside the export).
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { TOP_SITES_HASHES } from '../../src/guard/telemetry/top-sites-data'

describe('the agent\'s copy of the top-sites list', () => {
  it('equals the browser\'s own list', () => {
    const real = createRequire(import.meta.url)('../../../../desktop/browser-services/top-sites.cjs') as { hashes: string }
    expect(TOP_SITES_HASHES).toBe(real.hashes)
  })
})

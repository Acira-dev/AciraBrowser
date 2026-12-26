// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { looksRaw, plainError } from './plainError'

describe('plainError (C6)', () => {
  it('keeps a sentence the core wrote', () => {
    for (const s of ['That rule is locked. Change it in Settings.', 'Acira could not find that tab.', 'Nothing to undo.', 'The OK was not accepted by the AI.']) expect(looksRaw(s), s).toBe(false)
    expect(plainError(new Error('That rule is locked.'), 'Could not change that rule.')).toBe('That rule is locked.')
  })
  it('replaces plumbing with the card\'s own words', () => {
    for (const s of ['ECONNRESET: socket hang up at Object.<anonymous> (/app/core/ipc.js:88:13)', 'TypeError: Cannot read properties of undefined', '{"ok":false,"code":"E_STALE"}', 'ERR_ABORTED', 'Request failed with status code 500 at /app/x.ts:1:1', '']) {
      expect(looksRaw(s), s).toBe(true)
      expect(plainError(new Error(s), 'Could not send your answer.')).toBe('Could not send your answer.')
    }
    expect(plainError(undefined, 'x')).toBe('x')
  })
})

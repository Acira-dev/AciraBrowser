// SPDX-License-Identifier: AGPL-3.0-only
// Agent review round 2 (review): the picker's error mapping. "Never a raw code in the person's face": an unknown upper-case code (a word boundary was a backspace character in the pattern, so it never matched) becomes the plain sentence.
import { describe, expect, it, vi } from 'vitest'

const invoke = vi.fn()
vi.mock('../../ipc/client', () => ({ ipc: () => ({ invoke }) }))

import { pickElement } from './api'
import { tr } from '../../ui/tr'

const fail = (code: string, message = ''): void => { invoke.mockReset(); invoke.mockRejectedValue(Object.assign(new Error(message), { code })) }

describe('pickElement errors', () => {
  it('an unknown raw code such as TARGET_FRAME_GONE is turned into the plain sentence, never shown', async () => {
    fail('TARGET_FRAME_GONE', 'TARGET_FRAME_GONE')
    await expect(pickElement()).rejects.toThrow(tr('pn.rules.api.thePageCouldNotBe'))
  })
  it('a code inside a longer message is found too', async () => {
    fail('', 'pick failed: PICKER_OVERLAY_LOST (frame 3)')
    await expect(pickElement()).rejects.toThrow(tr('pn.rules.api.thePageCouldNotBe'))
  })
  it('the known codes keep their own sentences, a cancel is quiet, and an ordinary error is passed on', async () => {
    fail('NO_PAGE_TAB'); await expect(pickElement()).rejects.toThrow(tr('pn.rules.api.openThePageFirstThen'))
    fail('CANCELLED'); await expect(pickElement()).resolves.toBeNull()
    invoke.mockReset(); invoke.mockRejectedValue(new Error('disk full')); await expect(pickElement()).rejects.toThrow('disk full')
  })
})

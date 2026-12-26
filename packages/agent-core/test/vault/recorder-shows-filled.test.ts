// SPDX-License-Identifier: AGPL-3.0-only
// VAULT3 (feature 2 leftover): the replay recorder asks the same question as the screenshot tool. A LATER document of a tab that paints a copy of a value the vault typed
// (the document-level withhold ended at the navigation) is not recorded, not even for an approval card; a probe that cannot answer withholds; no probe, or an answer of "no", records as before.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef } from '../../src/contracts'
import { FlightRecorder, type FrameRow, type RecorderRun } from '../../src/replay'
import { FakeHost, MemStore } from '../runtime/helpers'

const home: ProfileRef = { profileId: 'prof-a', label: 'A', name: 'Personal', home: true }
const run: RecorderRun = { id: 'run-1', chatId: 'chat-1', home, isLive: () => true, takeoverFor: () => undefined }

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 })
})
afterEach(() => {
  vi.useRealTimers()
})

function make(probe?: (tabId: string) => Promise<boolean>) {
  const host = new FakeHost()
  const store = new MemStore()
  const recorder = new FlightRecorder({ host, store, now: () => Date.now(), ...(probe ? { showsFilledValue: probe } : {}) })
  const rows = () => store.repo<FrameRow>('frames').list()
  return { host, recorder, rows }
}

describe('FlightRecorder: a page that paints a copy of a filled value is not recorded', () => {
  it('no probe: recorded as before', async () => {
    const { recorder, rows } = make()
    expect(await recorder.frame(run, { tabId: 'tab-1', kind: 'tick' })).toBeDefined()
    expect(rows()).toHaveLength(1)
  })

  it('the probe says "no copy": recorded', async () => {
    const { recorder, rows } = make(async () => false)
    expect(await recorder.frame(run, { tabId: 'tab-1', kind: 'tick' })).toBeDefined()
    expect(rows()).toHaveLength(1)
  })

  it('the probe says the page shows a copy: nothing is captured, not for a tick and not for an approval card', async () => {
    const { host, recorder, rows } = make(async () => true)
    expect(await recorder.frame(run, { tabId: 'tab-1', kind: 'tick' })).toBeUndefined()
    expect(await recorder.frame(run, { tabId: 'tab-1', kind: 'pre', forApproval: true })).toBeUndefined()
    expect(rows()).toHaveLength(0)
    expect(host.captureCount).toBe(0)
  })

  it('a probe that throws or hangs withholds the frame (fail closed)', async () => {
    const boom = make(async () => {
      throw new Error('no page session')
    })
    expect(await boom.recorder.frame(run, { tabId: 'tab-1', kind: 'tick' })).toBeUndefined()
    expect(boom.rows()).toHaveLength(0)
    const hang = make(() => new Promise<boolean>(() => undefined))
    const pending = hang.recorder.frame(run, { tabId: 'tab-1', kind: 'tick' })
    await vi.advanceTimersByTimeAsync(2500)
    expect(await pending).toBeUndefined()
    expect(hang.rows()).toHaveLength(0)
  })

  it('the page moved to one with a copy while the picture was taken: the picture is dropped', async () => {
    let calls = 0
    const { recorder, rows } = make(async () => ++calls > 1)
    expect(await recorder.frame(run, { tabId: 'tab-1', kind: 'tick' })).toBeUndefined()
    expect(calls).toBe(2)
    expect(rows()).toHaveLength(0)
  })
})

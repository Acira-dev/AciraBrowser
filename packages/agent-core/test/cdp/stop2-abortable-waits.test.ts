// SPDX-License-Identifier: AGPL-3.0-only
// STOP2 (real run REAL26: with five helper pages open, Stop needed 2.5 s until everything stood still; 0.44 s on the run before): the waits that follow a navigation ran a page function of up to 1.5-2 s
// (DOM quiet, text stable) that did not listen to Stop, so a step that was in them ended up to 1.9 s after the person pressed Stop and the run's end waited for it. They now return the moment the signal aborts.
import { describe, expect, it } from 'vitest'
import { waitForInteractive } from '../../src/cdp/interactive-wait'
import { waitForQuiet, waitForTextStable } from '../../src/cdp/settle'

/** A page whose page function never answers (a renderer busy with a hanging load): only the caller's own bound or an abort can end the wait. */
const hungSession = () =>
  ({
    Runtime: {
      evaluate: async (p: { expression: string }) => (p.expression === 'document.readyState' ? { result: { value: 'complete' } } : { result: { objectId: 'doc-1' } }),
      callFunctionOn: () => new Promise(() => undefined),
      releaseObjectGroup: async () => ({}),
    },
  }) as never

const abortAfter = (ms: number) => {
  const ac = new AbortController()
  setTimeout(() => ac.abort(new Error('Stopped')), ms)
  return ac.signal
}

describe('STOP2 the waits after a navigation end the moment Stop is pressed', () => {
  it('waitForQuiet: a 1.5 s page function ends at the abort, not at its own cap', async () => {
    const t0 = Date.now()
    const r = await waitForQuiet(hungSession(), { quietMs: 300, maxMs: 1500 }, abortAfter(60))
    const took = Date.now() - t0
    expect(r).toBe(true)
    expect(took).toBeLessThan(400)
  })
  it('waitForTextStable: a 2 s page function ends at the abort', async () => {
    const t0 = Date.now()
    await waitForTextStable(hungSession(), { stableMs: 300, maxMs: 2000 }, abortAfter(60))
    expect(Date.now() - t0).toBeLessThan(400)
  })
  it('waitForInteractive: the whole wait (walk page and ordinary page) ends at the abort with reason aborted', async () => {
    const page = { getSession: async () => ({ session: hungSession() }) } as never
    for (const opts of [{ networkMaxMs: 1500 }, {}]) {
      const t0 = Date.now()
      const r = await waitForInteractive(page, { ...opts, signal: abortAfter(60) })
      expect(r.reason).toBe('aborted')
      expect(Date.now() - t0).toBeLessThan(400)
    }
  })
  it('without an abort the waits keep their own caps (nothing else changed)', async () => {
    const t0 = Date.now()
    await waitForQuiet(hungSession(), { quietMs: 50, maxMs: 200 })
    const took = Date.now() - t0
    expect(took).toBeGreaterThanOrEqual(150)
    expect(took).toBeLessThan(900)
  })
})

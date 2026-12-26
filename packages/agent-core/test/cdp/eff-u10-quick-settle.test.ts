// SPDX-License-Identifier: AGPL-3.0-only
// EFF-U10 (RULED 14 Dec 2026 by the team; real shop run: one `extract` over 7 product pages spent about 9 s on each navigation): a busy shop page keeps starting beacons / XHRs, so "no request in flight" never came and
// every page waited for the 8 s cap. A page the engine walks to itself (extract over several addresses) now waits for the document (past DOMContentLoaded), a quiet DOM, and the network only a short bounded time.
// The ordinary navigation (the model's own `navigate`, a click) is unchanged.
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/cdp/settle', async (orig) => ({ ...(await orig<typeof import('../../src/cdp/settle')>()), waitForQuiet: async () => true }))
const { QUICK_SETTLE_NETWORK_MS, waitForInteractive } = await import('../../src/cdp/interactive-wait')

const page = { getSession: async () => ({ session: { Runtime: { evaluate: async () => ({ result: { value: 'complete' } }) } } }) } as never
const busyFor = (ms: number) => { const t0 = Date.now(); return { get busy() { return Date.now() - t0 < ms } } as never }

describe('EFF-U10 the bounded network hold (scaled: the product cap is 8 s, the bound 1.5 s)', () => {
  it('a page that never goes network-quiet: the wait ran to the cap before; now it ends at the bound with the page usable', async () => {
    const before = await waitForInteractive(page, { watch: busyFor(60_000), maxMs: 1200 })
    expect(before.reason).toBe('timeout') // the old behaviour: held to the cap, "still loading"
    expect(before.waitedMs).toBeGreaterThanOrEqual(1150)
    const after = await waitForInteractive(page, { watch: busyFor(60_000), maxMs: 1200, networkMaxMs: 300 })
    expect(after).toMatchObject({ settled: true, reason: 'ready' })
    expect(after.waitedMs).toBeGreaterThanOrEqual(250)
    expect(after.waitedMs).toBeLessThan(700)
    console.log(`EFF-U10 scaled numbers: cap ${before.waitedMs} ms -> bounded ${after.waitedMs} ms (product: 8000 ms cap -> ${QUICK_SETTLE_NETWORK_MS} ms bound plus the DOM-quiet wait)`)
  })
  it('a network that clears sooner ends the wait sooner (the bound is a ceiling, never a floor)', async () => {
    const r = await waitForInteractive(page, { watch: busyFor(120), maxMs: 1200, networkMaxMs: 900 })
    expect(r.reason).toBe('ready')
    expect(r.waitedMs).toBeLessThan(500)
  })
  it('with no bound given nothing changed: a request in flight holds the wait up to the cap', async () => {
    const r = await waitForInteractive(page, { watch: busyFor(60_000), maxMs: 500 })
    expect(r).toMatchObject({ settled: false, reason: 'timeout' })
  })
  it('the bound is 1.5 s (the cap stays 8 s)', () => {
    expect(QUICK_SETTLE_NETWORK_MS).toBe(1500)
  })
})

// SPDX-License-Identifier: AGPL-3.0-only
// SPEED5 NAV (item 2): a key press whose navigation was held for the check ends only when the released navigation committed.
// REAL39 K1-K3: the tool's own result (its settle saw no navigation: it was parked) came BEFORE the release, the release ended the step at once, and the
// batch's next read ran on the page that was being replaced (3 of 3 runs). The step now waits for the host's "committed and loaded" and says so.
import { describe, expect, it } from 'vitest'
import type { ToolResult } from '../../src/contracts'
import { makeTrialHarness } from '../helpers/trial-runner-harness'

const NAV = { url: 'https://shop.a.test/search?q=mouse', method: 'GET', resourceType: 'mainFrame' }
const PRESSED: ToolResult = { ok: true, delivery: 'done', data: { text: 'Pressed Enter. No visible change.', diff: '(no change)', effect: 'no_change', tab: 'tab-1' } }

function resultOf(o: Awaited<ReturnType<ReturnType<typeof makeTrialHarness>['runner']['run']>>) {
  if (o.kind !== 'result') throw new Error(`expected a result, got fallback ${o.reason}`)
  return o
}

describe('a navigation released after the tool already finished', () => {
  it('the step ends after the new page committed, says so, and the old "no change" is not what the model reads', async () => {
    const h = makeTrialHarness({ decide: () => 'allow', toolResult: () => PRESSED, scenario: { requests: [NAV], afterRelease: { delayMs: 250, url: 'https://shop.a.test/search?q=mouse' } } })
    const t0 = Date.now()
    const out = resultOf(await h.runner.run(h.input()))
    const done = Date.now()
    expect(h.host.releaseCalls).toBe(1)
    expect(h.host.afterReleaseAsked).toBe(1)
    expect(h.host.committedAt, 'the new document committed before the step ended').toBeGreaterThan(0)
    expect(done).toBeGreaterThanOrEqual(h.host.committedAt)
    expect(done - t0).toBeGreaterThanOrEqual(240)
    expect(out.result.ok).toBe(true)
    const d = (out.result as { data: Record<string, unknown> }).data
    expect(d.effect).toBe('navigated')
    expect(d.url).toBe('https://shop.a.test/search?q=mouse')
    expect(String(d.text)).toContain('Pressed Enter.')
    expect(String(d.text)).toContain('The page navigated after this action; take a snapshot to read the new page.')
    expect(d.diff).toBeUndefined()
    expect(out.result.delivery).toBe('done')
  })

  it('a navigation that failed to load says the request was sent but the page did not load', async () => {
    const h = makeTrialHarness({ decide: () => 'allow', toolResult: () => PRESSED, scenario: { requests: [NAV], afterRelease: { delayMs: 10, failed: true } } })
    const out = resultOf(await h.runner.run(h.input()))
    const d = (out.result as { data: Record<string, unknown> }).data
    expect(String(d.text)).toContain('The request was sent, but the next page did not load')
    expect(d.effect).toBe('page_changed')
  })

  it('nothing to wait for without a released navigation: the result is the tool\'s own, at once, unchanged', async () => {
    const h = makeTrialHarness({ decide: () => 'allow', toolResult: () => PRESSED, scenario: { requests: [{ url: 'https://api.shop.a.test/v1/like', method: 'POST', body: '{"id":1}' }], afterRelease: { delayMs: 5_000 } } })
    const t0 = Date.now()
    const out = resultOf(await h.runner.run(h.input()))
    expect(Date.now() - t0).toBeLessThan(1_000)
    expect(out.result).toEqual({ ...PRESSED, delivery: 'done' })
  })

  it('a host without settleAfterRelease keeps today\'s behaviour', async () => {
    const h = makeTrialHarness({ decide: () => 'allow', toolResult: () => PRESSED, scenario: { requests: [NAV] } })
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.result).toEqual({ ...PRESSED, delivery: 'done' })
  })

  it('a tool that is still waiting behind the held navigation finishes as before (the tool\'s own result or the commit, whichever first)', async () => {
    const h = makeTrialHarness({ decide: () => 'allow', toolHangsWhileHeld: true, toolResult: () => PRESSED, scenario: { requests: [NAV], afterRelease: { delayMs: 30, url: 'https://shop.a.test/search?q=mouse' } } })
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.result.ok).toBe(true)
    expect(h.host.afterReleaseAsked).toBe(1)
  })
})

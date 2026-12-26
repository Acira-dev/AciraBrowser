// SPDX-License-Identifier: AGPL-3.0-only
// Test-only capture: wraps the reference request classification and detectors so that every call a suite makes is appended (one JSON line) to the file named by ACIRA_TRIAL_CAPTURE.
// Used only with vitest.capture.config.ts; test/quarantine/trial-core-equality.test.ts replays the file (ACIRA_TRIAL_REPLAY) against the compiled core. Nothing here changes a result.

import { appendFileSync } from 'node:fs'
import { vi } from 'vitest'

const file = process.env.ACIRA_TRIAL_CAPTURE
function rec(f: string, a: unknown[]): void {
  if (!file) return
  try {
    appendFileSync(file, JSON.stringify({ f, a }) + '\n')
  } catch {
    /* capture is best effort */
  }
}

vi.mock('../../src/quarantine/trial-protocol', async (orig) => {
  const m = await orig<typeof import('../../src/quarantine/trial-protocol')>()
  return {
    ...m,
    classifyRequest: (r: Parameters<typeof m.classifyRequest>[0]) => (rec('classifyRequest', [r]), m.classifyRequest(r)),
    isPspHost: (h: string) => (rec('isPspHost', [h]), m.isPspHost(h)),
    isTelemetryUrl: (u: string) => (rec('isTelemetryUrl', [u]), m.isTelemetryUrl(u)),
    verbEffect: (n: string) => (rec('verbEffect', [n]), m.verbEffect(n)),
  }
})
vi.mock('../../src/quarantine/trial-leaks', async (orig) => {
  const m = await orig<typeof import('../../src/quarantine/trial-leaks')>()
  return {
    ...m,
    panHits: (v: readonly string[]) => (rec('panHits', [v]), m.panHits(v)),
    keyHits: (v: readonly string[]) => (rec('keyHits', [v]), m.keyHits(v)),
    plausibleCard: (d: string) => (rec('plausibleCard', [d]), m.plausibleCard(d)),
    shannonEntropy: (s: string) => (rec('shannonEntropy', [s]), m.shannonEntropy(s)),
    urlShape: (u: string, o?: Parameters<typeof m.urlShape>[1]) => (rec('urlShape', [u, o]), m.urlShape(u, o)),
    chunkingShape: (r: Parameters<typeof m.chunkingShape>[0]) => (rec('chunkingShape', [r]), m.chunkingShape(r)),
    opaqueBody: (b: Parameters<typeof m.opaqueBody>[0], p: boolean) => (rec('opaqueBody', [b, p]), m.opaqueBody(b, p)),
  }
})
// the body test lives in trial-reference.ts (it moved there from trial-facts.ts)
vi.mock('../../src/quarantine/trial-reference', async (orig) => {
  const m = await orig<typeof import('../../src/quarantine/trial-reference')>()
  return { ...m, bodyParsed: (t: string | undefined) => (rec('bodyParsed', [t]), m.bodyParsed(t)) }
})

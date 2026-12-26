// SPDX-License-Identifier: AGPL-3.0-only
// R101 SYNCFIX (the core's side of the shell's P3 record): the sentinel resolver answers 'drop' only for a decision about the endpoint (the person said no, or a block-level rule / the engine dropped it on facts);
// a question that nobody answered (timed out, cancelled by Stop, stale) or a request of a run that is gone is 'drop_unanswered', so the shell does not remember it as a "no" for the page's own site.
import { describe, expect, it } from 'vitest'
import { wireTrialShell } from '../../src/runtime/trial-shell'

type Answer = 'release' | 'drop' | 'drop_unanswered'
function wire(outcome: { kind: string }, live = true) {
  let resolver: ((info: Record<string, unknown>) => Promise<Answer> | Answer) | null = null
  const run = {
    id: 'r1', isLive: () => live, home: { profileId: 'p', label: 'A', name: 'Personal', color: '#000', home: true }, userMessages: ['Fill in the sheet'], principal: { kind: 'agent' }, intent: { sites: [] },
    scopeOrigins: new Set<string>(), abort: new AbortController(), posture: 'ask_first', tripwireHits: 0, privateTaints: 0, suspicious: false,
  }
  wireTrialShell({
    host: { trial: { sentinel: { setResolver: (fn: never) => (resolver = fn), setClassifier: () => undefined }, gate: { onDownloadBlocked: () => () => undefined, allowDownload: () => undefined } } } as never,
    findRun: (id: string) => (id === 'r1' ? (run as never) : undefined),
    claimOf: () => undefined,
    lastActionOf: () => undefined,
    quarantine: { judgeEgress: () => ({ verdict: 'clean', ruleIds: [], reasons: [], facts: {}, heldEffects: [] }) } as never,
    approvals: { request: (async () => outcome) as never, consume: () => true },
    ledger: { emit: () => undefined } as never,
    onError: (where: string, e: unknown) => {
      throw new Error(`${where}: ${String(e)}`)
    },
  } as never)
  const ask = (reason: string, runId = 'r1') => resolver!({ id: '1', url: 'https://app.editor.example/d/1/sync', method: 'POST', resourceType: 'xhr', runId, tabId: undefined, reason, upload: { bytes: 10 } })
  return { ask }
}

describe('R101 SYNCFIX: what the resolver tells the shell', () => {
  it('the person said no: drop (a decision about this endpoint)', async () => {
    // R101 ENGINE7a: since CARD22 E4 / SEC3 a held 'probation_new_endpoint' is decided by the engine on its facts (no question, answer 'drop_facts', engine7a-facts-drop.test.ts); the question the person answers is effect_late's
    expect(await wire({ kind: 'denied' }).ask('effect_late')).toBe('drop')
  })
  it('a question that expired, was cancelled by Stop or withdrawn: drop_unanswered (no decision about this endpoint)', async () => {
    expect(await wire({ kind: 'expired' }).ask('effect_late')).toBe('drop_unanswered')
    expect(await wire({ kind: 'cancelled' }).ask('effect_late')).toBe('drop_unanswered')
  })
  it('a block-level rule drops at once without a question and stays a decision on facts', async () => {
    expect(await wire({ kind: 'granted' }).ask('qblock:F7')).toBe('drop')
  })
  it('the run is gone: no decision about the endpoint', async () => {
    expect(await wire({ kind: 'denied' }, false).ask('probation_new_endpoint')).toBe('drop_unanswered')
    expect(await wire({ kind: 'denied' }).ask('probation_new_endpoint', 'other-run')).toBe('drop_unanswered')
  })
})

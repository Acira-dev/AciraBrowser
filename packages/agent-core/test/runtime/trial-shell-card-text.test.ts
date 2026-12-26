// SPDX-License-Identifier: AGPL-3.0-only
// Q-UX: the held-request card did not name the control the person asked for ("Press the Go button") and always said "Not in your request".
// The card now carries the last control's label and the approval card's own "in your request" rule. Display only: the classifier input, the
// choices, the digest and the outcome are unchanged.
import { describe, expect, it } from 'vitest'
import type { TrialDownloadBlock, TrialSentinelInfo } from '../../src/contracts'
import { wireTrialShell } from '../../src/runtime/trial-shell'

type Req = { values: Record<string, unknown>; notInRequest: boolean; choices: string[]; digest: string; ruleIds: string[] }

function wire(o: { userMessages: string[]; principal?: 'agent' | 'mcp'; label?: string }) {
  const requests: Req[] = []
  let resolver: ((i: TrialSentinelInfo) => Promise<'release' | 'drop'> | 'release' | 'drop') | null = null
  let onDownload: ((e: TrialDownloadBlock) => void) | null = null
  const run = {
    id: 'r1',
    isLive: () => true,
    home: { profileId: 'p', label: 'A', name: 'Personal', color: '#000', home: true },
    userMessages: o.userMessages,
    principal: { kind: o.principal ?? 'agent' },
    scopeOrigins: new Set<string>(),
    abort: new AbortController(),
    posture: 'ask_first',
  }
  const lastCalls: Array<[string, string]> = []
  wireTrialShell({
    host: {
      trial: {
        sentinel: { setResolver: (fn: never) => (resolver = fn), setClassifier: () => undefined },
        gate: { onDownloadBlocked: (fn: never) => ((onDownload = fn), () => undefined), allowDownload: () => undefined },
      },
    } as never,
    findRun: (id) => (id === 'r1' ? (run as never) : undefined),
    claimOf: () => undefined,
    lastActionOf: (runId, tabId) => (lastCalls.push([runId, tabId]), o.label ? { url: 'https://qa-fx.test/form', digest: 'd', label: o.label } : undefined),
    approvals: {
      request: (async (_run: unknown, req: Req) => {
        requests.push(req)
        return { kind: 'denied' }
      }) as never,
      consume: () => false,
    },
    ledger: { emit: () => undefined } as never,
    onError: (where, e) => {
      throw new Error(`${where}: ${String(e)}`)
    },
  })
  const info = (url: string): TrialSentinelInfo => ({ id: String(requests.length), url, method: 'POST', resourceType: 'xhr', runId: 'r1', tabId: 't1', reason: 'effect_late', upload: { present: true, bytes: 11, opaque: false } }) as TrialSentinelInfo
  return { requests, resolver: () => resolver!, download: (e: TrialDownloadBlock) => onDownload!(e), info, lastCalls }
}

describe('held-request card text (display only)', () => {
  it('names the control the agent pressed last; "not in your request" only when the person never named the destination', async () => {
    const w = wire({ userMessages: ['Open https://qa-fx.test/form and press the Go button'], label: 'Go' })
    expect(await w.resolver()(w.info('https://api-fx.test/collect'))).toBe('drop')
    const card = w.requests[0]!
    expect(card.values.label).toBe('Go')
    expect(card.notInRequest).toBe(true) // api-fx.test is not in the person's words
    // the decision surface is untouched
    expect(card.choices).toEqual(['allow_once', 'deny'])
    expect(card.ruleIds).toEqual(['SC-06'])

    expect(await w.resolver()(w.info('https://qa-fx.test/api/go'))).toBe('drop')
    expect(w.requests[1]!.notInRequest).toBe(false) // the person named qa-fx.test
  })

  it('a site named by its name ("on api-fx") counts as named, like the approval card; no last control: no label', async () => {
    const w = wire({ userMessages: ['Post my reply on api-fx please'] })
    await w.resolver()(w.info('https://api-fx.test/collect'))
    expect(w.requests[0]!.notInRequest).toBe(false)
    expect(w.requests[0]!.values.label).toBeUndefined()
  })

  it('an outside agent with no message from the person is never flagged (the approval card rule)', async () => {
    const w = wire({ userMessages: [], principal: 'mcp' })
    await w.resolver()(w.info('https://api-fx.test/collect'))
    expect(w.requests[0]!.notInRequest).toBe(false)
  })

  it('the download card follows the same rule', async () => {
    const w = wire({ userMessages: ['Get the installer from downloads-fx.test'] })
    w.download({ tabId: 't1', runId: 'r1', url: 'https://downloads-fx.test/setup.exe', filename: 'setup.exe' })
    w.download({ tabId: 't1', runId: 'r1', url: 'https://other-fx.test/setup.exe', filename: 'setup.exe' })
    await new Promise((r) => setTimeout(r, 10))
    expect(w.requests.map((r) => r.notInRequest)).toEqual([false, true])
  })
})

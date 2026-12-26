// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-A: what the core says when the shell withholds a site permission from an agent-held tab (once per kind and site, one quiet line) and when a download that nobody on Acira's
// side started is dropped (a notice, never a card); an executable the agent started still gets its card, now with the size.
import { describe, expect, it } from 'vitest'
import type { TrialDownloadBlock, TrialPermissionWithheld } from '../../src/contracts'
import { wireTrialShell } from '../../src/runtime/trial-shell'

function wire() {
  const emitted: Array<{ tpl: string; level: string; values: Record<string, unknown> }> = []
  const cards: Array<{ values: Record<string, unknown> }> = []
  let onDownload: ((e: TrialDownloadBlock) => void) | null = null
  let onPermission: ((e: TrialPermissionWithheld) => void) | null = null
  const run = { id: 'r1', isLive: () => true, home: { profileId: 'p', label: 'A', name: 'Personal', color: '#000', home: true }, userMessages: [], principal: { kind: 'agent' }, scopeOrigins: new Set<string>(), abort: new AbortController(), posture: 'ask_first' }
  wireTrialShell({
    host: {
      trial: {
        sentinel: { setResolver: () => undefined, setClassifier: () => undefined },
        gate: {
          onDownloadBlocked: (fn: never) => ((onDownload = fn), () => undefined),
          onPermissionWithheld: (fn: never) => ((onPermission = fn), () => undefined),
          allowDownload: () => undefined,
        },
      },
    } as never,
    findRun: (id) => (id === 'r1' ? (run as never) : undefined),
    claimOf: () => undefined,
    approvals: { request: (async (_run: unknown, req: { values: Record<string, unknown> }) => (cards.push(req), { kind: 'denied' })) as never, consume: () => false },
    ledger: { emit: (_run: unknown, e: { tpl: string; level: string; values: Record<string, unknown> }) => emitted.push(e) } as never,
    onError: (where, e) => {
      throw new Error(`${where}: ${String(e)}`)
    },
  })
  return { emitted, cards, permission: (e: TrialPermissionWithheld) => onPermission!(e), download: (e: TrialDownloadBlock) => onDownload!(e) }
}

describe('a site permission withheld from an agent-held tab', () => {
  it('one quiet line per kind and site: "location", not repeated for the same site, again for another kind', () => {
    const w = wire()
    const ask = (kind: string, url = 'https://stores.example/find') => w.permission({ tabId: 't1', runId: 'r1', permission: 'geolocation', kind, url })
    ask('location')
    ask('location')
    ask('location', 'https://stores.example/other-page')
    ask('camera')
    ask('location', 'https://other.example/')
    expect(w.emitted.map((e) => [e.tpl, e.level, e.values.kind, e.values.host])).toEqual([
      ['notice.permission_withheld', 'info', 'location', 'stores.example'],
      ['notice.permission_withheld', 'info', 'camera', 'stores.example'],
      ['notice.permission_withheld', 'info', 'location', 'other.example'],
    ])
  })
  it('a run that is gone gets nothing', () => {
    const w = wire()
    w.permission({ tabId: 't1', runId: 'nope', permission: 'geolocation', kind: 'location', url: 'https://x.example/' })
    expect(w.emitted).toHaveLength(0)
  })
})

describe('downloads on an agent-held tab', () => {
  it('one nobody on Acira\'s side started: a warning notice with the file and the site, no card', () => {
    const w = wire()
    w.download({ tabId: 't1', runId: 'r1', url: 'https://ads.example.net/f/installer.pdf', filename: 'installer.pdf', reason: 'not_started_by_agent', bytes: 1000 })
    expect(w.cards).toHaveLength(0)
    expect(w.emitted).toHaveLength(1)
    expect(w.emitted[0]).toMatchObject({ tpl: 'notice.download_blocked', level: 'warn', values: { filename: 'installer.pdf', host: 'ads.example.net', why: 'not_started_by_agent' } })
  })
  it('an executable the agent started is asked about, with its file name, site and size', async () => {
    const w = wire()
    w.download({ tabId: 't1', runId: 'r1', url: 'https://cdn.other.example/setup.exe', filename: 'setup.exe', byName: true, bytes: 52_428_800 })
    await new Promise((r) => setTimeout(r, 0))
    expect(w.cards).toHaveLength(1)
    expect(w.cards[0]!.values).toMatchObject({ filename: 'setup.exe', host: 'cdn.other.example', size: '50 MB' })
  })
})

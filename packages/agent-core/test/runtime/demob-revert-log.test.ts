// SPDX-License-Identifier: AGPL-3.0-only
// R101 DEMO-B: a real run (25 Nov, Gmail compose stuck in a LATER tab) showed `notice.sentinel_reverted {status partial, residue 2}` on the first Gmail tab, 0.4 s after the sentinel dropped ~20 of the page's
// own static-icon fetches (body-less GET, type xhr, no page attribution: B5 taint_origin from text read on another site). The recording could not say WHICH stores that revert touched.
// These tests pin (1) the behaviour as it is (the drop stays a drop, the revert still runs once, the notice is unchanged: nothing is weakened) and (2) the new QA-only line that names the KINDS of
// residue, never a name / value / address, so the next real run can say whether the revert touched the page's persisted state.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { revertQaLine, wireTrialShell } from '../../src/runtime/trial-shell'

const TAB = 'tab-12b5a215-c683-45d5-a42e-fe3461b9f6e0'
// the recorded shape of the dropped request (host names are placeholders): GET, type xhr, no body, 0 bytes, an icon file path, no query
const ICON = 'https://ssl.example-cdn.test/ui/v1/icons/mail/gm3/1x/attach_file_baseline_nv700_20dp.png'

function wire(revert: () => Promise<{ status: string; residue: string[] } | undefined>) {
  let resolver: ((info: Record<string, unknown>) => Promise<'release' | 'drop' | 'drop_unanswered'>) | null = null
  const emitted: Array<Record<string, unknown>> = []
  const reverts: Array<[string, string]> = []
  const run = { id: 'r1', isLive: () => true, home: { profileId: 'p', label: 'A', name: 'Personal', color: '#000', home: true }, userMessages: ['send a mail'], principal: { kind: 'agent' }, scopeOrigins: new Set<string>(), abort: new AbortController(), posture: 'ask_first', suspicious: false }
  wireTrialShell({
    host: { trial: { sentinel: { setResolver: (fn: never) => (resolver = fn), setClassifier: () => undefined }, gate: { onDownloadBlocked: () => () => undefined, allowDownload: () => undefined } } } as never,
    findRun: (id) => (id === 'r1' ? (run as never) : undefined),
    claimOf: () => undefined,
    revertLastAction: async (runId, tabId) => {
      reverts.push([runId, tabId])
      return revert()
    },
    quarantine: { judgeEgress: () => ({ verdict: 'allow', ruleIds: [], facts: {}, heldEffects: [] }) } as never,
    approvals: { request: (async () => ({ kind: 'denied' })) as never, consume: () => false },
    ledger: { emit: (_run: unknown, ev: Record<string, unknown>) => emitted.push(ev) } as never,
    onError: (where, e) => {
      throw new Error(`${where}: ${String(e)}`)
    },
  })
  return {
    run,
    emitted,
    reverts,
    drop: (over: Record<string, unknown> = {}) =>
      resolver!({ id: '9', url: ICON, method: 'GET', resourceType: 'xhr', hasBody: false, runId: 'r1', tabId: TAB, reason: 'qblock:B5', ...over }),
  }
}
const flush = () => new Promise((r) => setTimeout(r, 5))

describe('R101 DEMO-B: the revert after a sentinel drop', () => {
  const prior = process.env.ACIRA_QA_RUN
  afterEach(() => {
    vi.restoreAllMocks()
    if (prior === undefined) delete process.env.ACIRA_QA_RUN
    else process.env.ACIRA_QA_RUN = prior
  })

  it('the recorded icon request is still DROPPED and the click is still reverted once; the notice is as before (nothing weakened)', async () => {
    delete process.env.ACIRA_QA_RUN
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const w = wire(async () => ({ status: 'partial', residue: ['idb:gmail_state:delete_failed', 'cookie:SIDCC@.example.test:restore_failed'] }))
    expect(await w.drop()).toBe('drop')
    await flush()
    expect(w.reverts).toEqual([['r1', TAB]])
    expect(w.emitted.filter((e) => e.tpl === 'notice.sentinel_reverted')).toEqual([{ type: 'notice', level: 'warn', tpl: 'notice.sentinel_reverted', values: { status: 'partial', residue: 2 } }])
    expect(log.mock.calls.filter((c) => String(c[0]).startsWith('[acira-revert]'))).toHaveLength(0) // not a QA run: nothing is printed
  })

  it('a QA run prints ONE line: tab, the dropped request (method, type, host), status, the KINDS of residue; never a name, a value, a path', async () => {
    process.env.ACIRA_QA_RUN = '1'
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const w = wire(async () => ({ status: 'partial', residue: ['idb:gmail_state:delete_failed', 'cookie:SIDCC@.example.test:restore_failed'] }))
    await w.drop()
    await flush()
    const lines = log.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('[acira-revert]'))
    expect(lines).toEqual(['[acira-revert] tab=61b9f6e0 by=GET xhr ssl.example-cdn.test status=partial residue=idb:1+cookie:1']) // the last 8 characters of the tab id
    expect(lines[0]).not.toMatch(/gmail_state|SIDCC|\/ui\/v1|attach_file|png/)
  })

  it('an exact revert and "no residue" read as such; a revert that threw or timed out is named by kind', () => {
    expect(revertQaLine({ status: 'exact', residue: [] }, 'tab-aaaaaaaa11112222')).toBe('[acira-revert] tab=11112222 by=- status=exact residue=-')
    expect(revertQaLine({ status: 'partial', residue: ['revert_timeout', 'revert_error:boom at /x/y'] }, 'tab-1', { method: 'post', resourceType: 'ping', url: 'https://a.example.test/p?q=secret' })).toBe(
      '[acira-revert] tab=tab-1 by=POST ping a.example.test status=partial residue=revert_timeout:1+revert_error:1',
    )
  })
})

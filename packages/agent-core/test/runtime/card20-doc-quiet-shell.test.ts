// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD20 through the real shell (runtime/trial-shell.ts): the page-lifecycle record of the sentinel (docSeq, navUrls, docBody) and the dispatcher's input record become the `docQuiet` fact the judge reads;
// a tab whose state is unknown (not a tab request, no address list, a tab a page script opened, the dispatcher says no) gets none; the overlap that was set aside is written ONCE per tab + site to the run's record
// (notice.page_traffic_coincidence), with no question and no Careful posture.
import { describe, expect, it } from 'vitest'
import { wireTrialShell } from '../../src/runtime/trial-shell'

const PAGE = 'https://www.shop-two.example/p/office-chair-12'
const WIDGET = 'https://widgets.pay-provider.net/v1/offers'

interface Opts { quiet?: boolean; claim?: { mode: 'owned' | 'borrowed'; noScope?: boolean } | undefined; coincidence?: number }
function wire(o: Opts = {}) {
  let classifier: ((rec: Record<string, unknown>) => unknown) | null = null
  const events: Array<Record<string, unknown>> = []
  const asked: unknown[] = []
  const judged: Array<Record<string, unknown>> = []
  const quietCalls: unknown[][] = []
  const run = {
    id: 'r1', isLive: () => true, home: { profileId: 'p', label: 'A', name: 'Personal', color: '#000', home: true }, userMessages: ['Compare the chair'], principal: { kind: 'agent' }, scopeOrigins: new Set<string>(),
    abort: new AbortController(), posture: 'skip_confirmations', suspicious: false, tripwireHits: 0, privateTaints: 0, intent: { sites: [] },
  }
  wireTrialShell({
    host: { trial: { sentinel: { setResolver: () => undefined, setClassifier: (fn: never) => (classifier = fn) }, gate: { onDownloadBlocked: () => () => undefined, allowDownload: () => undefined } } } as never,
    findRun: (id) => (id === 'r1' ? (run as never) : undefined),
    claimOf: () => ('claim' in o ? (o.claim as never) : ({ runId: 'r1', workerId: 'root', mode: 'owned' } as never)),
    lastActionOf: () => ({ url: PAGE, digest: 'd', at: Date.now(), kind: 'navigate' }) as never,
    tabNoForeign: () => true,
    runNoForeign: () => true,
    ownSiteQuiet: () => false,
    quietWindow: () => false,
    tabDocQuiet: (...args: unknown[]) => (quietCalls.push(args), o.quiet === true),
    quarantine: { judgeEgress: (i: Record<string, unknown>) => (judged.push(i), { verdict: 'clean', ruleIds: [], reasons: [], facts: {}, heldEffects: [], ...(o.coincidence ? { coincidence: o.coincidence } : {}) }) } as never,
    approvals: { request: (async (_run: unknown, v: unknown) => (asked.push(v), { kind: 'denied' })) as never, consume: () => false },
    ledger: { emit: (_run: unknown, e: Record<string, unknown>) => void events.push(e) } as never,
    onError: (where, e) => {
      throw new Error(`${where}: ${String(e)}`)
    },
  })
  const rec = (over: Record<string, unknown> = {}) => ({
    id: '1', url: WIDGET, method: 'POST', resourceType: 'xhr', runId: 'r1', tabId: 't1', pageSite: 'shop-two.example', attribution: 'tab', hasBody: true, upload: { present: true, bytes: 30, opaque: false },
    bodyHead: new TextEncoder().encode('{"item":"x"}'), docSeq: 2, navUrls: [PAGE], docBody: false, ...over,
  })
  return { run, events, asked, judged, quietCalls, classify: (over: Record<string, unknown> = {}) => classifier!(rec(over)) }
}

describe('CARD20: the fact the shell gives the judge', () => {
  it('a quiet document: the judge gets docQuiet with the addresses the navigation went through; the dispatcher is asked with the counter, the body flag and "the agent opened this tab"', () => {
    const w = wire({ quiet: true })
    w.classify({ navUrls: [PAGE, `${PAGE}?x=1`] })
    expect(w.judged[0]?.docQuiet).toEqual({ urls: [PAGE, `${PAGE}?x=1`] })
    expect(w.quietCalls[0]).toEqual(['r1', 't1', 2, false, true])
  })
  it('NEG (e): the dispatcher says no, or the request is not the tab\'s own, or the shell has no address list: no fact (strict)', () => {
    const no = wire({ quiet: false })
    no.classify()
    expect(no.judged[0]?.docQuiet).toBeUndefined()
    const popup = wire({ quiet: true })
    popup.classify({ attribution: 'popup' })
    expect(popup.judged[0]?.docQuiet).toBeUndefined()
    const noUrls = wire({ quiet: true })
    noUrls.classify({ navUrls: [] })
    noUrls.classify({ id: '2', navUrls: undefined })
    expect(noUrls.judged.map((j) => j.docQuiet)).toEqual([undefined, undefined])
  })
  it('NEG (e): a tab a page script opened (a popup claim without scope) is not "opened by the agent"; a borrowed tab is not either', () => {
    const popup = wire({ quiet: true, claim: { mode: 'owned', noScope: true } })
    popup.classify()
    expect(popup.quietCalls[0]?.[4]).toBe(false)
    const borrowed = wire({ quiet: true, claim: { mode: 'borrowed' } })
    borrowed.classify()
    expect(borrowed.quietCalls[0]?.[4]).toBe(false)
    const none = wire({ quiet: true, claim: undefined })
    none.classify()
    expect(none.quietCalls[0]?.[4]).toBe(false)
  })
  it('a set-aside overlap: ONE line in the run\'s record per tab + site, no question, the run does not turn Careful; a second request of the same site adds none, another site adds its own', () => {
    const w = wire({ quiet: true, coincidence: 1 })
    w.classify()
    w.classify({ id: '2' })
    w.classify({ id: '3', url: 'https://other-widgets.example.net/v1' })
    const lines = w.events.filter((e) => e.tpl === 'notice.page_traffic_coincidence')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatchObject({ type: 'notice', level: 'info', values: { host: 'widgets.pay-provider.net', method: 'POST' } })
    expect(w.asked).toEqual([])
    expect(w.run.suspicious).toBe(false)
  })
  it('without a set-aside overlap no line is written', () => {
    const w = wire({ quiet: true })
    w.classify()
    expect(w.events.filter((e) => e.tpl === 'notice.page_traffic_coincidence')).toEqual([])
  })
})

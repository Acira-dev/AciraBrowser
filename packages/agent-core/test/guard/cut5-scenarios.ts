// SPDX-License-Identifier: AGPL-3.0-only
// CUT5: the scenarios of the three synchronous paths (the sentinel's question, the download judge, the page-opened tab judge) and of the task clearance, driven through the REAL runtime (run manager,
// dispatcher, trial shell; the browser is the runtime harness's fake host plus a fake trial shell that records what the browser would do). The same module runs twice: imported from source (the
// uncut build, its local logic) and bundled with the cut plugin (test/guard/cut5-entry.ts: the release form, its decisions from the wire stand-in of the server).
import type { RuntimeDeps } from '../../src/runtime'
import type { TabId } from '../../src/contracts'
import { createContentGuard, createPolicyEngine, createRulesPort } from '../../src/policy'
import { createQuarantineGate } from '../../src/quarantine/gate'
import { fakeAgentFactory, FakeHost, type Harness, makeHarness, startIdleAgentRun } from '../runtime/helpers'

const idleAgent = () =>
  fakeAgentFactory(
    (opts) =>
      new Promise<void>((resolve) => {
        if (opts.signal?.aborted) return resolve()
        opts.signal?.addEventListener('abort', () => resolve(), { once: true })
      }),
  )

type Fn = (...a: never[]) => unknown
interface Trial {
  classifier: Fn | null
  resolver: Fn | null
  judge: Fn | null
  blocked: Fn[]
}
function fakeTrial(): { t: Trial; trial: unknown } {
  const t: Trial = { classifier: null, resolver: null, judge: null, blocked: [] }
  const trial = {
    begin: async () => {
      throw new Error('no trial in this rig')
    },
    abortRun: () => undefined,
    sentinel: { setResolver: (fn: Fn | null) => void (t.resolver = fn), setClassifier: (fn: Fn | null) => void (t.classifier = fn) },
    gate: {
      onDownloadBlocked: (fn: Fn) => (t.blocked.push(fn), () => undefined),
      allowDownload: () => undefined,
      setDownloadJudge: (fn: Fn | null) => ((t.judge = fn), () => undefined),
    },
  }
  return { t, trial }
}

export interface Rig {
  h: Harness
  t: Trial
  run: ReturnType<Harness['runObj']>
  tabId: TabId
  questions(): number
  dispose(): Promise<void>
}

const asked = (h: Harness) => h.events.filter((e) => (e as { type?: string }).type === 'approval.requested').length
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A run of the idle agent on a tab of `page`, the trial shell wired. `over` = the guard's deps (the bundle: the server's client and task lifecycle). */
export async function rig(text: string, page: string, over: Partial<RuntimeDeps> = {}): Promise<Rig> {
  const host = new FakeHost()
  const { t, trial } = fakeTrial()
  ;(host as unknown as { trial: unknown }).trial = trial
  // the real services (a cut bundle carries their cut forms): the policy engine, the content guard, the rules, the quarantine gate
  const guard = createContentGuard()
  const policy = createPolicyEngine({ guard })
  const rules = createRulesPort(policy)
  const quarantine = createQuarantineGate({ guard, now: () => Date.now(), collectEvidence: async () => ({}) as never })
  const h = makeHarness({ host, agent: idleAgent(), overrides: { policy, guard, rules, quarantine, grants: { check: () => ({ ok: true, grantId: 'g' }), flowAllowed: () => true, revoke: () => undefined }, ...over } as never })
  const { run } = await startIdleAgentRun(h, { text })
  for (let i = 0; i < 400 && !run.permit; i++) await sleep(5) // the task's permit (the card flow runs beside the start)
  const tab = h.host.addTab(page, { active: false })
  h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
  await h.rt.tabs.whenReady(run.id, 'root')
  return { h, t, run, tabId: tab.tabId as TabId, questions: () => asked(h), dispose: () => h.rt.dispose() }
}

/** Settles a pending decision or notes that the person was asked (a question is never answered here). */
async function settle<T>(p: Promise<T>, r: Rig, before: number, ms = 3000): Promise<T | 'asked'> {
  let done: { v: T } | undefined
  let err: unknown
  void p.then((v) => (done = { v }), (e) => (err = e))
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (err) throw err
    if (done) return done.v
    if (r.questions() > before) return 'asked'
    await sleep(3)
  }
  return 'timeout' as never
}

// ---- the sentinel ----
export interface SentinelCase {
  name: string
  url: string
  method?: string
  resourceType?: string
  bytes?: number
}
/** What became of each request: 'pass' (it went out without a question: passed at the hold, or released by the resolver), 'asked', or the resolver's drop. */
export async function sentinelOutcomes(r: Rig, cases: readonly SentinelCase[]): Promise<Array<{ name: string; out: string }>> {
  const out: Array<{ name: string; out: string }> = []
  let n = 0
  for (const c of cases) {
    const id = `req-${++n}`
    const rec = {
      id,
      url: c.url,
      method: c.method ?? 'GET',
      resourceType: c.resourceType ?? 'xhr',
      runId: r.run.id,
      tabId: r.tabId,
      attribution: 'tab',
      initiatorOrigin: 'https://www.shop.example',
      pageSite: 'www.shop.example',
      ...(c.bytes ? { upload: { bytes: c.bytes } } : {}),
    }
    const v = (r.t.classifier as unknown as (x: unknown) => { hold?: boolean; pass?: boolean; reason?: string } | null)(rec)
    if (v && v.hold === false && v.pass) {
      out.push({ name: c.name, out: 'pass' })
      continue
    }
    const reason = v && v.hold ? String(v.reason) : 'unseen_cross_site' // null = the shell's own hold of a request to a destination not seen before
    const before = r.questions()
    const res = await settle((r.t.resolver as unknown as (x: unknown) => Promise<string>)({ ...rec, reason }), r, before)
    out.push({ name: c.name, out: res === 'release' ? 'pass' : String(res) })
  }
  return out
}

// ---- the download judge ----
export interface DownloadCase {
  name: string
  file: string
  site: string
}
/** What became of each file: 'allow' (let go, no question), 'block' (cancelled), 'asked'. The browser's side: the judge at the event, then the held file reported to the shell. */
export async function downloadOutcomes(r: Rig, cases: readonly DownloadCase[]): Promise<Array<{ name: string; sync: string; out: string }>> {
  const out: Array<{ name: string; sync: string; out: string }> = []
  for (const c of cases) {
    const url = `${c.site}/get/${encodeURIComponent(c.file)}`
    const j = (r.t.judge as unknown as (x: unknown) => { decision: string; cls?: string } | undefined)({ runId: r.run.id, tabId: r.tabId, url, filename: c.file, pageUrl: `${c.site}/files` })
    if (!j) throw new Error('not judged')
    if (j.decision !== 'ask') {
      out.push({ name: c.name, sync: j.decision, out: j.decision })
      continue
    }
    const before = r.questions()
    let released: boolean | undefined
    const done = new Promise<void>((resolve) => {
      for (const fn of r.t.blocked) (fn as unknown as (e: unknown) => void)({ tabId: r.tabId, runId: r.run.id, url, filename: c.file, judged: j, release: (ok: boolean) => ((released = ok), resolve(), true) })
    })
    const res = await settle(done, r, before)
    out.push({ name: c.name, sync: j.decision, out: res === 'asked' ? 'asked' : released ? 'allow' : 'block' })
  }
  return out
}

// ---- the page-opened tab judge ----
export interface OpenedCase {
  name: string
  url: string
}
type Disp = { judgePageOpened(run: unknown, o: unknown): { ok: boolean; why: string }; judgePageOpenedLater?(run: unknown, o: unknown): Promise<{ ok: boolean; why: string }> }
/** Whether each page-opened tab becomes the run's: the dispatcher's judgement as the tool context uses it (the cut build: the later one, the tab held until then). */
export async function openedOutcomes(r: Rig, cut: boolean, cases: readonly OpenedCase[]): Promise<Array<{ name: string; sync: boolean; ok: boolean }>> {
  const d = (r.h.rt as unknown as { dispatcher: Disp }).dispatcher
  const out: Array<{ name: string; sync: boolean; ok: boolean }> = []
  for (const c of cases) {
    const o = { opener: r.tabId, openerUrl: 'https://www.shop.example/list', url: c.url }
    const sync = d.judgePageOpened(r.run, o).ok
    const ok = cut ? (await d.judgePageOpenedLater!(r.run, o)).ok : sync
    out.push({ name: c.name, sync, ok })
  }
  return out
}

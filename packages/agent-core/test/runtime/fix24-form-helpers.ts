// SPDX-License-Identifier: AGPL-3.0-only
// FIX23 / FIX24 shared rig: a run on nodejs.org with a GET form (the version selector), the agent's step on it, and the page's own navigation caused by it. The page's navigation can be fired DURING the step (as the
// real page does: the selector navigates while the browser settles the agent's choice) or after it ended.
import { afterEach, expect } from 'vitest'
import { fieldHash } from '../../src/runtime/form-allowance'
import { createContentGuard, createPolicyEngine, createRulesPort } from '../../src/policy'
import { FakeTrialHost } from '../helpers/fake-trial-host'
import { fakeAgentFactory, FakeHost, type Harness, makeHarness, startIdleAgentRun } from './helpers'

const idleAgent = () =>
  fakeAgentFactory((opts) => new Promise<void>((resolve) => {
    if (opts.signal?.aborted) return resolve()
    opts.signal?.addEventListener('abort', () => resolve(), { once: true })
  }))
let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

export const PAGE = 'https://nodejs.org/en/download'
/** the version selector's own GET form: the action is the page's own address, the chosen version goes in the query */
export const ACTION = 'https://nodejs.org/en/download'
export const VERSIONS = ['v20.19.0', 'v22.20.0', 'v26.15.0']
export const FORM_FIELDS = [{ n: 'version', v: VERSIONS.map(fieldHash), s: true as const }]
/** the form's own GET submission with the chosen option: the same path, the option in the query */
export const DEST = 'https://nodejs.org/en/download?version=v26.15.0'

export interface StepSpec {
  kind: 'click' | 'select' | 'type' | 'check' | 'uncheck'
  text?: string
  target?: Record<string, unknown>
  url?: string
  /** another tab than the run's first (a tab id of the same host) */
  tabId?: string
  /** the page's own navigation fired while the step is in flight (the page navigates as the browser settles the choice) */
  pageNav?: string
  /** how the person answers a question the page's navigation raises (default: no) */
  answerNav?: 'deny' | 'allow_once'
}
export interface StepOutcome {
  /** what the navigation fired during the step returned (undefined: none fired) */
  navOk?: boolean
  /** the questions the page's navigation raised */
  navAsked: number
}

export async function setup(o: { page?: string; text?: string } = {}) {
  const trial = new FakeTrialHost() as FakeTrialHost & { sentinel: unknown; gate: unknown }
  trial.sentinel = { setResolver: () => undefined, setClassifier: () => undefined }
  trial.gate = { onDownloadBlocked: () => () => undefined, allowDownload: () => undefined }
  const host = new FakeHost()
  Object.assign(host, { trial })
  const guard = createContentGuard()
  const real = createPolicyEngine({ guard })
  const rules = createRulesPort(real)
  const h = makeHarness({ host, agent: idleAgent(), overrides: { policy: real, guard: guard as never, rules } })
  hs.push(h)
  const { run } = await startIdleAgentRun(h, { text: o.text ?? 'Compare the latest stable versions of Node.js and Python: open https://nodejs.org and https://www.python.org' })
  const tab = h.host.addTab(o.page ?? PAGE)
  h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
  await h.rt.tabs.whenReady(run.id, 'root')
  let n = 0
  const fire = (url: string, extra: Record<string, unknown> = {}, tabId = tab.tabId) => h.host.fireNavigation({ tabId, url, kind: 'navigate', acting: false, pageInitiated: true, method: 'GET', ...extra } as never) // RULED 11 Dec 2026 by the team (FIX28 brief, R8-02): "in the core `method === undefined` or anything but GET = NOT covered (fail closed)": the honest form submission is a GET that the host now tells; a test that wants another case passes `method` itself
  const step = async (spec: StepSpec): Promise<StepOutcome> => {
    const name = `form_step_${++n}`
    const url = spec.url ?? o.page ?? PAGE
    const out: StepOutcome = { navAsked: 0 }
    let navStarted = false
    h.rt.registerTool({
      name, description: 'x', inputSchema: { safeParse: (v: unknown) => ({ success: true, data: v }) }, effect: 'write' as const,
      async facts() {
        return {
          tool: name, kind: spec.kind, effect: 'write' as const, tabId: (spec.tabId ?? tab.tabId) as typeof tab.tabId, url, origin: new URL(url).origin, ...(spec.text !== undefined ? { text: spec.text } : {}),
          target: { ref: 'e2', role: spec.kind === 'select' ? 'combobox' : 'button', name: spec.kind === 'select' ? 'Version' : 'Submit', tagName: spec.kind === 'select' ? 'select' : 'button', ...(spec.kind === 'click' ? { inputType: 'submit' } : {}), backendNodeId: 5, isCredentialField: false, isPaymentField: false, formAction: ACTION, formMethod: 'get', formFields: FORM_FIELDS, ...spec.target },
          effectGuard: { hint: 'none' as const, reasons: [], inspectable: true, control: '#f' },
        }
      },
      async run() {
        if (spec.pageNav) {
          navStarted = true
          out.navOk = await fire(spec.pageNav)
        }
        return { ok: true as const, delivery: 'done' as const, data: { text: 'done' } }
      },
    } as never)
    const p = h.rt.dispatcher.dispatch(run, { tool: name, args: {}, workerId: 'root', signal: new AbortController().signal })
    let settled = false
    void p.then(() => { settled = true }, () => { settled = true })
    const seen = new Set<string>()
    const t0 = Date.now()
    while (!settled && Date.now() - t0 < 8000) {
      for (const a of h.rt.approvals.pending(run.id)) {
        if (seen.has(a.id)) continue
        seen.add(a.id)
        if (navStarted) {
          out.navAsked++
          h.rt.answerApproval({ id: a.id, choice: spec.answerNav ?? 'deny', via: 'panel' })
        } else {
          // the step's own question (a POST form, an address the rules ask about): this rig tests what the PAGE's navigation after it does
          h.rt.answerApproval({ id: a.id, choice: 'allow_once', via: 'panel' })
        }
      }
      await new Promise((r) => setTimeout(r, 25))
    }
    expect(await p).toMatchObject({ ok: true })
    return out
  }
  const nav = (url = DEST, extra: Record<string, unknown> = {}, tabId = tab.tabId) => fire(url, extra, tabId)
  /** the page's navigation (after the step ended) still asks: a card is raised; the person says no; the navigation is cancelled */
  const asked = async (url = DEST, extra: Record<string, unknown> = {}, tabId = tab.tabId): Promise<boolean> => {
    const before = h.rt.approvals.pending(run.id).length
    const p = nav(url, extra, tabId)
    await h.waitFor(() => h.rt.approvals.pending(run.id).length > before)
    h.rt.answerApproval({ id: h.rt.approvals.pending(run.id).at(-1)!.id, choice: 'deny', via: 'panel' })
    return (await p) === false
  }
  return { h, run, tab, step, nav, asked }
}

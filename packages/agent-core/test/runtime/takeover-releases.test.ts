// SPDX-License-Identifier: AGPL-3.0-only
// Take over stops everything Acira holds for the tab: a "yes" given afterwards (the panel, a phone, a chat channel) releases no held request, no held download and no parked page navigation. A browser-prompt
// pause becomes an ordinary take-over the moment the person uses the tab.
import { describe, expect, it, vi } from 'vitest'
import type { TabId, Verdict } from '../../src/contracts'
import { personHoldsTab } from '../../src/runtime/takeover'
import { wireTrialShell, type TrialShellDeps } from '../../src/runtime/trial-shell'
import { makeHarness, scriptedModel, sleep, startIdleAgentRun, type Harness } from './helpers'

async function rig(settings: { helpTimeoutMs?: number } = {}) {
  const h = makeHarness({ model: scriptedModel([{ text: 'working', hang: true }]).model, overrides: { settings } })
  const { run } = await startIdleAgentRun(h)
  const tab = h.host.addTab('https://shop.test/cart')
  h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
  return { h, run, tabId: tab.tabId }
}

/** The question now waiting is answered "allow once" from the phone, after `before` ran. */
async function yesFromPhone(h: Harness, runId: string, before: () => void = () => {}): Promise<void> {
  await h.waitFor(() => h.rt.approvals.pending(runId).length === 1)
  before()
  expect(h.rt.approvals.answer({ id: h.rt.approvals.pending(runId)[0]!.id, choice: 'allow_once', via: 'phone' })).toMatchObject({ ok: true })
}

describe('a yes releases nothing on a tab the person has taken', () => {
  it('a parked page navigation', async () => {
    const { h, run, tabId } = await rig()
    const verdict = { decision: 'ask', actionClass: 'nav_new_origin', ruleIds: ['default.nav'], reasonTpl: 'why.default.nav_new_origin', locked: false } as unknown as Verdict
    const park = (): Promise<boolean> =>
      (h.rt as unknown as { askPageNavigation(r: unknown, w: string, e: { tabId: TabId; url: string; kind: string }, v: Verdict, p: unknown): Promise<boolean> }).askPageNavigation(run, 'root', { tabId, url: 'https://other.test/', kind: 'navigate' }, verdict, run.home)
    const free = park()
    await yesFromPhone(h, run.id)
    expect(await free).toBe(true)
    const held = park()
    await yesFromPhone(h, run.id, () => h.host.fireUserInput(tabId))
    expect(await held).toBe(false)
    h.rt.stop(run.id, 'user')
  })

  it('a held request and a held download', async () => {
    const { h, run, tabId } = await rig()
    type Resolve = (info: unknown) => Promise<string>
    type Blocked = (e: unknown) => void
    const shell: { resolve?: Resolve; blocked?: Blocked } = {}
    const off = wireTrialShell({
      host: { trial: { sentinel: { setClassifier: () => {}, setResolver: (r: Resolve | null) => { shell.resolve = r ?? undefined } }, gate: { onDownloadBlocked: (f: Blocked) => { shell.blocked = f; return () => {} }, allowDownload: vi.fn() } } },
      findRun: () => run,
      claimOf: () => ({ runId: run.id, workerId: 'root', profile: run.home }),
      approvals: h.rt.approvals,
      ledger: h.rt.ledger,
      onError: () => {},
    } as unknown as TrialShellDeps)
    const hold = (id: string): Promise<string> => shell.resolve!({ id, runId: run.id, tabId, url: 'https://other.test/save', method: 'POST', reason: 'effect_late', resourceType: 'xhr' })
    const download = (release: (ok: boolean) => boolean): void => shell.blocked!({ runId: run.id, tabId, url: 'https://files.test/tool.exe', filename: 'tool.exe', reason: 'executable', release })

    const free = hold('s1')
    await yesFromPhone(h, run.id)
    expect(await free).toBe('release')
    const freeFile = vi.fn((_ok: boolean) => true)
    download(freeFile)
    await yesFromPhone(h, run.id)
    await h.waitFor(() => freeFile.mock.calls.length > 0)
    expect(freeFile.mock.calls).toEqual([[true]])

    const held = hold('s2')
    await yesFromPhone(h, run.id, () => h.host.fireUserInput(tabId))
    expect(await held).toBe('drop_unanswered')
    const heldFile = vi.fn((_ok: boolean) => true)
    download(heldFile)
    await yesFromPhone(h, run.id)
    await h.waitFor(() => heldFile.mock.calls.length > 0)
    expect(heldFile.mock.calls).toEqual([[false]])
    off()
    h.rt.stop(run.id, 'user')
  })
})

describe('a browser-prompt pause', () => {
  it('becomes an ordinary take-over when the person uses the tab: the step is aborted, the pause time limit no longer hands the tab back, and the waiting call still ends at the hand back', async () => {
    const { h, run, tabId } = await rig({ helpTimeoutMs: 40 })
    const waiting = h.rt.takeover.requestHelp(run, 'root', tabId, 'other', run.abort.signal, undefined, 'prompt')
    expect(run.takeoverFor(tabId)?.origin).toBe('prompt')
    expect(personHoldsTab(run, tabId)).toBe(false)
    const inFlight = run.tabSignal(tabId)
    h.host.fireUserInput(tabId)
    expect(run.takeoverFor(tabId)).toMatchObject({ kind: 'user_input' })
    expect(run.takeoverFor(tabId)?.origin).toBeUndefined()
    expect(inFlight.aborted).toBe(true)
    expect(personHoldsTab(run, tabId)).toBe(true)
    await sleep(90)
    expect(personHoldsTab(run, tabId)).toBe(true)
    h.rt.takeover.handback(run, tabId)
    expect(await waiting).toBe('handed_back')
    h.rt.stop(run.id, 'user')
  })
})

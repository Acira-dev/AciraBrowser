// DL-REVIEW (uncommitted): the cut-build escalated path at SHELL level: a server "allow" that arrives later (downloadHeld) on a kind the device table flagged (judged.escalated).
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TrialDownloadBlock } from '../../src/contracts'
import { FakeTrialHost } from '../helpers/fake-trial-host'
import { Dispatcher } from '../../src/runtime/dispatcher'
import { fakeAgentFactory, FakeHost, type Harness, makeHarness, startIdleAgentRun } from './helpers'

const idleAgent = () => fakeAgentFactory((opts) => new Promise<void>((resolve) => { if (opts.signal?.aborted) return resolve(); opts.signal?.addEventListener('abort', () => resolve(), { once: true }) }))
let hs: Harness[] = []
afterEach(async () => { for (const h of hs) await h.rt.dispose(); hs = []; vi.restoreAllMocks() })

async function setup(server: 'allow' | 'block' | 'ask', approvedAddress: string | undefined = undefined) {
  vi.spyOn(Dispatcher.prototype, 'judgeDownloadEvent').mockImplementation(() => ({ decision: 'ask', cls: 'plain', later: Promise.resolve({ decision: server, ...(approvedAddress ? { approvedEarlier: true, approvedAddress } : {}) }) }) as never)
  const trial = new FakeTrialHost() as FakeTrialHost & { sentinel: unknown; gate: unknown }
  const shell = { downloadFns: new Set<(e: TrialDownloadBlock) => void>(), judge: null as null | ((i: unknown) => unknown) }
  trial.sentinel = { setResolver: () => {}, setClassifier: () => {} }
  trial.gate = {
    onDownloadBlocked: (fn: (e: TrialDownloadBlock) => void) => (shell.downloadFns.add(fn), () => shell.downloadFns.delete(fn)),
    allowDownload: () => {}, revokeDownloads: () => {},
    setDownloadJudge: (fn: (i: unknown) => unknown) => ((shell.judge = fn), () => {}),
  }
  const host = new FakeHost(); Object.assign(host, { trial })
  const h = makeHarness({ host, agent: idleAgent() }); hs.push(h)
  const { run } = await startIdleAgentRun(h, { text: 'Get the report. https://mail.example' })
  const tab = h.host.addTab('https://mail.example/inbox')
  h.rt.tabs.claim(run, 'root', tab.tabId, 'owned'); await h.rt.tabs.whenReady(run.id, 'root')
  return { h, run, tab, shell }
}

describe('DL-REVIEW: cut build, server allow arriving later', () => {
  for (const [label, escalated, expectAsk, extra, approved] of [['escalated kind (device table asks)', true, true, {}], ['plain kind', false, false, {}], ['N5: a file the person declined earlier in the run (declinedEarlier): a server allow never saves it', false, true, { declinedEarlier: true }], ['DL9: a flagged kind the step\'s own question already covered, server allow with approvedEarlier: no second question', false, false, { escalated: true, coveredByStep: true, declaredAddress: 'https://a.test/x.zip' }, 'https://a.test/x.zip'], ['DL11: the GitHub press (undeclared by the page, approved by the person at the step): no second question, the person\'s pass', false, false, { undeclared: true, coveredByStep: true, declaredAddress: 'https://a.test/x.zip' }, 'https://a.test/x.zip'], ['DL10 (N6): the same, but the person approved ANOTHER address: asked', false, true, { escalated: true, coveredByStep: true, declaredAddress: 'https://a.test/x.zip' }, 'https://b.test/y.zip']] as const) {
    it(label, async () => {
      const { h, run, tab, shell } = await setup('allow', approved as string | undefined)
      expect(shell.judge).toBeTruthy()
      const url = 'https://mail.example/report.docm'
      shell.judge!({ tabId: tab.tabId, runId: run.id, url, filename: 'report.docm', mime: 'application/vnd.ms-word.document.macroEnabled.12' })
      const settled: string[] = []
      for (const fn of shell.downloadFns) fn({ tabId: tab.tabId, runId: run.id, url, filename: 'report.docm', judged: { decision: 'ask', cls: 'plain', ...(escalated ? { escalated: true } : {}), ...extra }, settle: ((o: string, id?: string) => { settled.push(`${o}:${id ?? ''}`) }) as never })
      await new Promise((r) => setTimeout(r, 50))
      if (expectAsk) {
        await h.waitFor(() => h.rt.approvals.pending(run.id).length === 1)
        expect(settled).toEqual([]) // nothing settled by the server alone
        h.rt.answerApproval({ id: h.rt.approvals.pending(run.id)[0]!.id, choice: 'deny', via: 'panel' })
        await h.waitFor(() => settled.length === 1)
        expect(settled[0]).toBe('denied:')
      } else {
        expect(h.rt.approvals.pending(run.id).length).toBe(0)
        expect(settled).toEqual([approved === 'https://a.test/x.zip' ? 'allowed:step_approved' : 'allowed:server_allow'])
      }
    })
  }
  it('server block on an escalated kind stays blocked', async () => {
    const { run, tab, shell } = await setup('block')
    const url = 'https://mail.example/x.html'
    shell.judge!({ tabId: tab.tabId, runId: run.id, url, filename: 'x.html' })
    const settled: string[] = []
    for (const fn of shell.downloadFns) fn({ tabId: tab.tabId, runId: run.id, url, filename: 'x.html', judged: { decision: 'ask', cls: 'plain', escalated: true }, settle: ((o: string) => { settled.push(o) }) as never })
    await new Promise((r) => setTimeout(r, 50))
    expect(settled).toEqual(['denied'])
  })
  // EXE2 (E2, cut form): the gate marks an undeclared program; whatever the server's later answer is, the shell blocks it unless the person's step answer named exactly this file
  for (const [label, approved, expectBlocked] of [['server allow, no person answer', undefined, true], ['server allow, the person answered for ANOTHER address', 'https://b.test/y.exe', true], ['the person answered the card of this very press target', 'https://a.test/x.exe', false]] as const) {
    it('EXE2 undeclared program: ' + label, async () => {
      const { h, run, tab, shell } = await setup('allow', approved)
      const url = 'https://a.test/x.exe'
      shell.judge!({ tabId: tab.tabId, runId: run.id, url, filename: 'x.exe' })
      const settled: string[] = []
      for (const fn of shell.downloadFns) fn({ tabId: tab.tabId, runId: run.id, url, filename: 'x.exe', judged: { decision: 'ask', cls: 'dangerous', escalated: true, undeclared: true, undeclaredProgram: true, coveredByStep: true, declaredAddress: url }, settle: ((o: string, id?: string) => { settled.push(o + ':' + (id ?? '')) }) as never })
      await new Promise((r) => setTimeout(r, 50))
      expect(h.rt.approvals.pending(run.id).length).toBe(0) // never a card
      expect(settled).toEqual([expectBlocked ? 'denied:' : 'allowed:step_approved'])
    })
  }
})

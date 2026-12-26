// SPDX-License-Identifier: AGPL-3.0-only
// Agent review 2 (19 Dec 2026), area review, O5 (RULED by the team): in a scheduled run a hand-off (a sign-in, a robot check, a code, a password the agent must not type) waited up
// to 15 minutes for a person who is not there, holding the tab and a run slot. Now it is answered at once like U10: the step is not done, the model is told plainly, the person gets ONE notice.
// What must not change: a chat the person watches still hands the tab over and waits for Hand back.
import { afterEach, describe, expect, it } from 'vitest'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from '../runtime/helpers'

const idleAgent = () => fakeAgentFactory((opts) => new Promise<void>((resolve) => {
  if (opts.signal?.aborted) return resolve()
  opts.signal?.addEventListener('abort', () => resolve(), { once: true })
}))
let hs: Harness[] = []
afterEach(async () => { for (const x of hs) await x.rt.dispose(); hs = [] })
const settle = <T,>(p: Promise<T>, ms = 1500) => Promise.race([p, new Promise<'waiting'>((r) => setTimeout(() => r('waiting'), ms))])

async function setup(kind: 'schedule' | 'agent') {
  const h = makeHarness({ agent: idleAgent() })
  hs.push(h)
  const { run } = await startIdleAgentRun(h, { chatId: `c-${kind}`, text: 'Every morning, read my dashboard on dash.test and tell me the numbers' })
  if (kind === 'schedule') (run as unknown as { principal: unknown }).principal = { kind: 'schedule', scheduleId: 'sch-help' }
  h.rt.markCardApplied(run.id)
  const tab = h.host.addTab('https://dash.test/login', { active: false })
  h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
  await h.rt.tabs.whenReady(run.id, 'root')
  const help = () => h.rt.dispatcher.dispatch(run, { tool: 'request_user_help', args: { tabId: tab.tabId, kind: 'other', reason: 'The dashboard needs the person to sign in' }, workerId: 'root', signal: new AbortController().signal })
  return { h, run, tab, help }
}
const notices = (h: Harness, runId: string) => h.events.filter((e) => e.runId === runId && e.type === 'notice').map((e) => (e as { tpl: string }).tpl)

describe('O5: a scheduled run never waits on a hand-off', () => {
  // RULED 25 Dec 2026 (R2): and the run stops there ("needs you"): the call is answered with the stop's own sentence, nothing after it is done
  it('request_user_help is answered at once: no lock, the step not done, the run stopped, one notice', async () => {
    const { h, run, tab, help } = await setup('schedule')
    await help() // the first "other" ask is turned back once (the agent's own tools first): unchanged
    const r = await settle(help())
    expect(r).not.toBe('waiting')
    expect((r as { ok: boolean }).ok).toBe(false)
    expect(h.rt.getRun(run.id)?.state).toMatch(/^stopp/)
    expect(h.events.filter((e) => e.runId === run.id && e.type === 'step' && (e.step.ruleIds ?? []).includes('unattended.no_person'))).toHaveLength(1)
    expect(run.takeoverFor(tab.tabId as never)).toBeUndefined()
    await settle(help())
    expect(notices(h, run.id).filter((t) => t === 'notice.unattended_skipped')).toHaveLength(1)
  })
  it('what must not change: in a chat the person watches, the tab is handed over and the call waits', async () => {
    const { run, tab, help, h } = await setup('agent')
    await help()
    const r = await settle(help(), 800)
    expect(r).toBe('waiting')
    expect(run.takeoverFor(tab.tabId as never)).toBeDefined()
    h.rt.stop(run.id, 'user')
  })
  it('a run with both a question it could not ask and a hand-off nobody could take gets ONE notice', async () => {
    const { h, run, tab, help } = await setup('schedule')
    h.world.elements.set('send', { role: 'button', name: 'Send', backendNodeId: 8 } as never)
    await h.rt.dispatcher.dispatch(run, { tool: 'act', args: { tab: tab.tabId, kind: 'click', ref: 'send' }, workerId: 'root', signal: new AbortController().signal })
    await help()
    await help()
    expect(notices(h, run.id).filter((t) => t === 'notice.unattended_skipped')).toHaveLength(1)
  })
})

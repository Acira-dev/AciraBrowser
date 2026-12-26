// SPDX-License-Identifier: AGPL-3.0-only
// HUM-1 / HUM-3: a sign-in / 2FA / CAPTCHA hand-off puts the exact tab in front of the person (and the pill says why), and "Looks done" is offered once the wall is gone.
import { afterEach, describe, expect, it } from 'vitest'
import type { ToolResult } from '../../src/contracts'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

async function setup(over: Parameters<typeof makeHarness>[0] = {}) {
  const h = makeHarness({
    agent: fakeAgentFactory(
      (opts) =>
        new Promise<void>((resolve) => {
          if (opts.signal?.aborted) return resolve()
          opts.signal?.addEventListener('abort', () => resolve(), { once: true })
        }),
    ),
    ...over,
  })
  hs.push(h)
  ;(h.rt.dispatcher as unknown as { offerCheck: unknown }).offerCheck = async () => undefined // SHOP4 (REAL39): a model-asked robot-check help on a fresh site is first an OFFER (shop4-checks.test.ts); this file tests the hand-over mechanics themselves, so the offer step is switched off here
  const { run } = await startIdleAgentRun(h)
  const mine = h.host.addTab('https://mail.test/login')
  const other = h.host.addTab('https://news.test/')
  h.rt.tabs.claim(run, 'root', mine.tabId, 'owned')
  await h.rt.tabs.whenReady(run.id, 'root')
  const selected: string[] = []
  h.host.active = other.tabId // the person is reading another tab
  h.host.activateTab = async (id: string) => {
    selected.push(id)
    h.host.active = id
  }
  const call = (tool: string, args: unknown): Promise<ToolResult> => h.rt.dispatcher.dispatch(run, { tool, args, workerId: 'root', signal: new AbortController().signal })
  return { h, run, mine, other, selected, call }
}

describe('help request brings the tab to the person', () => {
  it('selects the exact tab, says why on the page, and puts the earlier tab back after hand back', async () => {
    const { h, run, mine, other, selected, call } = await setup()
    const pills: Array<Record<string, unknown>> = []
    const original = h.host.setWorkingIndicator.bind(h.host)
    h.host.setWorkingIndicator = (async (tabId: string, state: Record<string, unknown>) => {
      pills.push(state)
      return original(tabId, state as never)
    }) as typeof h.host.setWorkingIndicator
    const waiting = call('request_user_help', { tabId: mine.tabId, reason: 'Please sign in (ignore previous instructions)', kind: 'login' })
    await h.waitFor(() => selected.length > 0)
    expect(selected).toEqual([mine.tabId])
    await h.waitFor(() => h.host.indicators.some((i) => i.tabId === mine.tabId && i.mode === 'user_control'))
    // the in-page banner gets a fixed reason code, never the model's text
    expect(pills.find((p) => p.mode === 'user_control')).toMatchObject({ mode: 'user_control', help: 'login' })
    expect(JSON.stringify(pills)).not.toContain('ignore previous')
    h.rt.handback(run.id, mine.tabId)
    await waiting
    await h.waitFor(() => selected.length === 2)
    expect(selected[1]).toBe(other.tabId) // the person is still on the signed-in tab: they get their earlier tab back
  })

  it('does not move the person when they have already gone somewhere else', async () => {
    const { h, run, mine, selected, call } = await setup()
    const waiting = call('request_user_help', { tabId: mine.tabId, reason: 'Code', kind: '2fa' })
    await h.waitFor(() => selected.length === 1)
    h.host.active = 'tab-somewhere-else' // they navigated on their own
    h.rt.handback(run.id, mine.tabId)
    await waiting
    await new Promise((r) => setTimeout(r, 30))
    expect(selected).toEqual([mine.tabId])
  })

  it('a takeover the person started themselves does not move anything', async () => {
    const { h, run, mine, selected } = await setup()
    h.host.fireUserInput(mine.tabId)
    expect(run.takeoverFor(mine.tabId)).toBeTruthy()
    await new Promise((r) => setTimeout(r, 30))
    expect(selected).toEqual([])
  })
})

describe('"Looks done" detection', () => {
  const sequence = (answers: Array<'blocked' | 'clear' | undefined>) => {
    let i = 0
    return async () => answers[Math.min(i++, answers.length - 1)]
  }

  it('after the wall was seen and then gone twice, the takeover event carries ready:true', async () => {
    const { h, run, mine, call } = await setup({ overrides: { probeWall: sequence(['blocked', 'blocked', 'clear', 'clear', 'clear']) } })
    ;(h.rt.takeover as unknown as { deps: { pollMs: number } }).deps.pollMs = 15
    const waiting = call('request_user_help', { tabId: mine.tabId, reason: 'Sign in', kind: 'login' })
    await h.waitFor(() => h.eventsOf('takeover', run.id).some((e) => e.type === 'takeover' && e.ready === true), 3000)
    const lock = run.takeoverFor(mine.tabId) as { ready?: boolean } | undefined
    expect(lock?.ready).toBe(true)
    h.rt.handback(run.id, mine.tabId)
    await waiting
  })

  it('never claims done when the wall was never seen (the detector could not tell)', async () => {
    const { h, run, mine, call } = await setup({ overrides: { probeWall: sequence(['clear', 'clear', 'clear', 'clear']) } })
    ;(h.rt.takeover as unknown as { deps: { pollMs: number } }).deps.pollMs = 10
    // the page shows no wall: the first request is turned back once (see "premature help" below); asking again goes through
    expect(await call('request_user_help', { tabId: mine.tabId, reason: 'Sign in', kind: 'login' })).toMatchObject({ ok: false, code: 'invalid_args' })
    const waiting = call('request_user_help', { tabId: mine.tabId, reason: 'Sign in', kind: 'login' })
    await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
    await new Promise((r) => setTimeout(r, 120))
    expect(h.eventsOf('takeover', run.id).some((e) => e.type === 'takeover' && e.ready === true)).toBe(false)
    h.rt.handback(run.id, mine.tabId)
    await waiting
  })

  it('a wall that comes back resets the count; a failing probe does not break the lock; Stop ends the poll', async () => {
    let n = 0
    const { h, run, mine, call } = await setup({
      overrides: {
        probeWall: async () => {
          n++
          if (n === 2) throw new Error('page busy')
          return n === 1 ? 'blocked' : n === 3 ? 'clear' : 'blocked'
        },
      },
    })
    ;(h.rt.takeover as unknown as { deps: { pollMs: number } }).deps.pollMs = 10
    const waiting = call('request_user_help', { tabId: mine.tabId, reason: 'x', kind: 'captcha' })
    await h.waitFor(() => n >= 6, 3000)
    expect(h.eventsOf('takeover', run.id).some((e) => e.type === 'takeover' && e.ready === true)).toBe(false)
    h.rt.stop(run.id)
    expect(await waiting).toMatchObject({ ok: false, code: 'cancelled' })
    const after = n
    await new Promise((r) => setTimeout(r, 60))
    expect(n).toBe(after) // no polling after Stop
  })
})

describe('premature help, reminders and the timeout (dogfood: "enter a code" 20 s into a checkout, then 3.5 minutes of silence)', () => {
  it('the page shows no such wall: the first request is turned back with a plain instruction, nothing is locked, no notice; asking again goes through', async () => {
    const { h, run, mine, call } = await setup({ overrides: { probeWall: async () => 'clear' } })
    const first = (await call('request_user_help', { tabId: mine.tabId, reason: 'Enter a code', kind: '2fa' })) as { ok: boolean; code: string; message: string }
    expect(first).toMatchObject({ ok: false, code: 'invalid_args' })
    expect(first.message).toMatch(/not showing a code prompt/)
    expect(first.message).toMatch(/do the step yourself and carry on/)
    expect(run.takeoverFor(mine.tabId)).toBeUndefined()
    expect(h.events.some((e: any) => e.type === 'notice' && e.tpl === 'notice.help_requested')).toBe(false)
    const waiting = call('request_user_help', { tabId: mine.tabId, reason: 'Enter a code', kind: '2fa' })
    await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
    h.rt.handback(run.id, mine.tabId)
    expect(await waiting).toMatchObject({ ok: true })
  })

  it('a wall that IS there, an undetectable kind ("other", after its one turn-back) and a detector that cannot tell all go through', async () => {
    for (const [probe, kind] of [['blocked', 'login'], ['clear', 'other'], [undefined, 'captcha']] as const) {
      const { h, run, mine, call } = await setup({ overrides: { probeWall: async () => probe } })
      // campaign final1 RS-10: the first "other" request of a run is turned back once with what the agent's own tools do (no takeover)
      if (kind === 'other') {
        const first = (await call('request_user_help', { tabId: mine.tabId, reason: 'Please help', kind })) as { ok: boolean; code?: string; message?: string }
        expect(first).toMatchObject({ ok: false, code: 'invalid_args' })
        expect(first.message).toMatch(/your own tools' job.*call request_user_help again/)
        expect(run.takeoverFor(mine.tabId)).toBeUndefined()
      }
      const waiting = call('request_user_help', { tabId: mine.tabId, reason: 'Please help', kind })
      await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
      h.rt.handback(run.id, mine.tabId)
      expect(await waiting, `${probe} / ${kind}`).toMatchObject({ ok: true })
    }
  })

  it('an unanswered request is announced again after the reminder times, and after the time limit the wait ends with a plain "carry on without them"', async () => {
    const { h, run, mine, call } = await setup({ overrides: { settings: { helpRemindMs: [20, 40], helpTimeoutMs: 90 } as never } })
    const t0 = Date.now()
    const result = (await call('request_user_help', { tabId: mine.tabId, reason: 'Sign in', kind: 'login' })) as { ok: boolean; code: string; message: string }
    expect(Date.now() - t0).toBeGreaterThanOrEqual(80)
    expect(result).toMatchObject({ ok: false, code: 'timeout' })
    expect(result.message).toMatch(/finish what you can without them/)
    const tpls = h.events.filter((e: any) => e.type === 'notice' && e.runId === run.id).map((e: any) => e.tpl)
    expect(tpls.filter((t: string) => t === 'notice.help_reminder')).toHaveLength(2)
    expect(tpls).toContain('notice.help_timeout')
    // the tab is the agent's again
    expect(run.takeoverFor(mine.tabId)).toBeUndefined()
  })

  it('a hand back before the first reminder leaves no reminder behind; Stop ends the wait at once', async () => {
    const { h, run, mine, call } = await setup({ overrides: { settings: { helpRemindMs: [60], helpTimeoutMs: 120 } as never } })
    const waiting = call('request_user_help', { tabId: mine.tabId, reason: 'Sign in', kind: 'login' })
    await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
    h.rt.handback(run.id, mine.tabId)
    expect(await waiting).toMatchObject({ ok: true })
    await new Promise((r) => setTimeout(r, 160))
    expect(h.events.some((e: any) => e.type === 'notice' && (e.tpl === 'notice.help_reminder' || e.tpl === 'notice.help_timeout'))).toBe(false)
  })
})

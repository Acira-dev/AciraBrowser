// SPDX-License-Identifier: AGPL-3.0-only
// AUTO1 (founder, 14 Dec 2026: "if there's a captcha that I need to solve and I solve it, Acira should automatically detect that it has been solved, and then it reruns the agent rather than me having to
// by hand click on hand back"): a robot check or a sign-in handed to the person continues BY ITSELF once the marked block is gone and the tab has been quiet, after a short countdown the person can stop.
// Both ways: it continues when it should, and it does not when the mark is still there, the person is typing, they said "Not yet", the run was stopped, the kind is a code, or a permission card is open.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ToolResult } from '../../src/contracts'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

const QUIET = 60
const COUNT = 140
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms))

// SECFIX2 (RULED 14 Dec 2026, the team: cookies are no evidence of a sign-in, in either direction): the host here says "no cookie, no storage, no sign-in at all" for every site, and a sign-in still continues on the
// wall detector, the move within the site and the person's real input. (Before, a session in these facts was one of the conditions.)
const NO_SESSION = { cookies: false, storage: false, httpAuth: false }

async function rig(extraTabs = 0) {
  const wall = { state: 'blocked' as 'blocked' | 'clear' | undefined, byTab: new Map<string, 'blocked' | 'clear'>() }
  const h = makeHarness({
    agent: fakeAgentFactory(
      (opts) =>
        new Promise<void>((resolve) => {
          if (opts.signal?.aborted) return resolve()
          opts.signal?.addEventListener('abort', () => resolve(), { once: true })
        }),
    ),
    overrides: {
      settings: { autoPollMs: 10, autoQuietMs: QUIET, autoCountdownMs: COUNT } as never,
      probeWall: async (_run, tabId) => wall.byTab.get(tabId) ?? wall.state,
      siteFacts: async () => NO_SESSION as never,
    },
  })
  hs.push(h)
  ;(h.rt.dispatcher as unknown as { offerCheck: unknown }).offerCheck = async () => undefined // SHOP4 (REAL39): a model-asked robot-check help on a fresh site is first an OFFER (shop4-checks.test.ts); this file tests the hand-over mechanics themselves, so the offer step is switched off here
  ;(h.rt.takeover as unknown as { deps: { pollMs: number } }).deps.pollMs = 15
  const { run } = await startIdleAgentRun(h)
  const mine = h.host.addTab('https://shop.test/verify?step=1')
  h.rt.tabs.claim(run, 'root', mine.tabId, 'owned')
  const more = Array.from({ length: extraTabs }, (_, i) => {
    const t = h.host.addTab(`https://shop.test/verify/${i + 2}?step=1`)
    h.rt.tabs.claim(run, 'root', t.tabId, 'owned')
    return t
  })
  await h.rt.tabs.whenReady(run.id, 'root')
  const call = (args: Record<string, unknown>): Promise<ToolResult> => h.rt.dispatcher.dispatch(run, { tool: 'request_user_help', args, workerId: 'root', signal: new AbortController().signal })
  const go = (tabId: string, url: string) => {
    const t = h.host.tabs.get(tabId)
    if (t) t.url = url
  }
  const handBack = vi.spyOn(h.rt, 'handback')
  const autoEvents = () => h.eventsOf('takeover').filter((e) => (e as { auto?: unknown }).auto)
  const resolved = (p: Promise<ToolResult>) => {
    const box = { done: false, result: undefined as ToolResult | undefined }
    void p.then((r) => {
      box.done = true
      box.result = r
    })
    return box
  }
  // SECFIX1: the person solved the check: the wall detector (which saw it first) says it is gone, and the tab is still on the page the agent was working on
  const solved = (tabId: string) => wall.byTab.set(tabId, 'clear')
  return { h, run, mine, more, call, go, wall, handBack, autoEvents, resolved, solved }
}

describe('AUTO1: a robot check cleared by the person continues by itself', () => {
  it('continues after the check is gone from the very page the agent was on and the tab is quiet, with a countdown first, through the Hand back path', async () => {
    const { h, run, mine, call, solved, handBack, autoEvents, resolved } = await rig()
    const waiting = resolved(call({ tabId: mine.tabId, reason: 'Please complete the check', kind: 'captcha' }))
    await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
    await settle(60) // the mark is taken (the address without its query)
    expect(waiting.done).toBe(false)
    solved(mine.tabId) // RULED 14 Dec 2026 (founder: a robot check counts as cleared only when the check is gone AND the original page is reachable again; the page moving to another address is not enough)
    await h.waitFor(() => autoEvents().length > 0, 1000)
    expect(waiting.done).toBe(false) // the countdown is showing, the run has not continued yet
    const ev = autoEvents()[0] as { auto: { endsAt: number }; ready?: boolean }
    expect(ev.auto.endsAt).toBeGreaterThan(Date.now() - 50)
    expect(h.host.indicators.some((i) => i.tabId === mine.tabId && i.mode === 'user_control')).toBe(true)
    await h.waitFor(() => waiting.done, 1500)
    expect(waiting.result?.ok).toBe(true)
    // exactly the Hand back function, for the run and the tab, with no note and not declined, and marked 'auto' (never the person's own press: RULED 14 Dec 2026 (founder: stricter, the call now names who handed back))
    expect(handBack).toHaveBeenCalledWith(run.id, mine.tabId, undefined, false, 'auto')
    expect(run.takeoverFor(mine.tabId)).toBeUndefined()
  })

  it('the query of the address is not part of the mark: a changed query alone is not "gone"', async () => {
    const { h, run, mine, call, go, wall, autoEvents, resolved } = await rig()
    const waiting = resolved(call({ tabId: mine.tabId, reason: 'check', kind: 'captcha' }))
    await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
    await settle(60)
    go(mine.tabId, 'https://shop.test/verify?step=2&token=abc')
    wall.state = 'blocked'
    await settle(QUIET + COUNT + 250)
    expect(autoEvents()).toHaveLength(0)
    expect(waiting.done).toBe(false)
    h.rt.handback(run.id, mine.tabId)
    await h.waitFor(() => waiting.done)
  })

  it('does NOT continue while the mark is present (same address, the wall detector still sees the wall)', async () => {
    const { h, run, mine, call, autoEvents, resolved } = await rig()
    const waiting = resolved(call({ tabId: mine.tabId, reason: 'check', kind: 'captcha' }))
    await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
    await settle(QUIET + COUNT + 300)
    expect(autoEvents()).toHaveLength(0)
    expect(waiting.done).toBe(false)
    expect(run.takeoverFor(mine.tabId)).toBeTruthy()
    h.rt.handback(run.id, mine.tabId)
    await h.waitFor(() => waiting.done)
  })

  it('does NOT continue while the person is typing; it continues once the tab has been quiet', async () => {
    const { h, run, mine, call, solved, autoEvents, resolved } = await rig()
    const waiting = resolved(call({ tabId: mine.tabId, reason: 'check', kind: 'captcha' }))
    await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
    await settle(50)
    solved(mine.tabId) // RULED 14 Dec 2026 (founder: the check is cleared when it is gone from the original page, not when the address moved)
    const until = Date.now() + QUIET + COUNT + 200
    while (Date.now() < until) {
      h.host.fireUserInput(mine.tabId) // typing on the tab
      await settle(15)
    }
    expect(autoEvents()).toHaveLength(0)
    expect(waiting.done).toBe(false)
    await h.waitFor(() => waiting.done, 2000) // they stopped: quiet, then the countdown, then on
    expect(waiting.result?.ok).toBe(true)
  })

  it('"Not yet" stops the countdown and no second one starts; Hand back still continues', async () => {
    const { h, run, mine, call, solved, autoEvents, resolved } = await rig()
    const waiting = resolved(call({ tabId: mine.tabId, reason: 'check', kind: 'captcha' }))
    await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
    await settle(50)
    solved(mine.tabId) // RULED 14 Dec 2026 (founder: see the first test of this block)
    await h.waitFor(() => autoEvents().length === 1, 1000)
    expect(h.rt.holdAuto(run.id, mine.tabId)).toBe(true)
    await settle(COUNT + QUIET + 300)
    expect(waiting.done).toBe(false)
    expect(autoEvents()).toHaveLength(1) // no second countdown in this hand-over
    // the bar goes back to its plain "Hand back" state
    const last = h.eventsOf('takeover').at(-1) as { auto?: unknown; state: string }
    expect(last.auto).toBeUndefined()
    expect(run.takeoverFor(mine.tabId)).toBeTruthy()
    h.rt.handback(run.id, mine.tabId)
    await h.waitFor(() => waiting.done)
    expect(waiting.result?.ok).toBe(true)
  })

  it('an input of the person during the countdown cancels it for good', async () => {
    const { h, run, mine, call, solved, autoEvents, resolved } = await rig()
    const waiting = resolved(call({ tabId: mine.tabId, reason: 'check', kind: 'captcha' }))
    await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
    await settle(50)
    solved(mine.tabId) // RULED 14 Dec 2026 (founder: see the first test of this block)
    await h.waitFor(() => autoEvents().length === 1, 1000)
    h.host.fireUserInput(mine.tabId)
    await settle(COUNT + QUIET + 300)
    expect(waiting.done).toBe(false)
    expect(autoEvents()).toHaveLength(1)
    h.rt.handback(run.id, mine.tabId)
    await h.waitFor(() => waiting.done)
  })

  it('Stop during the countdown ends the wait as Stop; nothing continues afterwards', async () => {
    const { h, run, mine, call, solved, autoEvents, handBack, resolved } = await rig()
    const waiting = resolved(call({ tabId: mine.tabId, reason: 'check', kind: 'captcha' }))
    await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
    await settle(50)
    solved(mine.tabId) // RULED 14 Dec 2026 (founder: see the first test of this block)
    await h.waitFor(() => autoEvents().length === 1, 1000)
    await h.rt.stop(run.id, 'user')
    await h.waitFor(() => waiting.done)
    expect(waiting.result?.ok).toBe(false)
    expect(JSON.stringify(waiting.result)).toContain('cancelled')
    await settle(COUNT + 200)
    expect(handBack).not.toHaveBeenCalled()
  })

  it('a permission card open: no countdown starts, and it starts once the card is answered', async () => {
    const { h, run, mine, call, solved, autoEvents, resolved } = await rig()
    const waiting = resolved(call({ tabId: mine.tabId, reason: 'check', kind: 'captcha' }))
    await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
    await settle(50)
    run.blockers.approvals = 1 // a card is open
    solved(mine.tabId) // RULED 14 Dec 2026 (founder: see the first test of this block)
    await settle(QUIET + COUNT + 300)
    expect(autoEvents()).toHaveLength(0)
    expect(waiting.done).toBe(false)
    run.blockers.approvals = 0
    await h.waitFor(() => waiting.done, 2000)
    expect(waiting.result?.ok).toBe(true)
  })

  it('a card that opens DURING the countdown stops it before it continues', async () => {
    const { h, run, mine, call, solved, autoEvents, resolved } = await rig()
    const waiting = resolved(call({ tabId: mine.tabId, reason: 'check', kind: 'captcha' }))
    await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
    await settle(50)
    solved(mine.tabId) // RULED 14 Dec 2026 (founder: see the first test of this block)
    await h.waitFor(() => autoEvents().length === 1, 1000)
    run.blockers.rules = 1
    await settle(COUNT + 150)
    expect(waiting.done).toBe(false)
    run.blockers.rules = 0
    await h.waitFor(() => waiting.done, 2500)
  })

  it('the element the agent pointed at: present = not gone; missing alone is NOT enough, the check detector itself must find no check now', async () => {
    const { h, run, mine, call, autoEvents, resolved, solved } = await rig()
    const seen = { look: 'present' as 'present' | 'gone' | undefined }
    const deps = (h.rt.takeover as unknown as { deps: Record<string, unknown> }).deps
    deps.pointOut = async (_r: unknown, _t: string, ref: string | undefined) => (ref === 'e12' ? { ref: 'e12', frameId: 'f1' } : undefined)
    deps.look = async () => seen.look
    const waiting = resolved(call({ tabId: mine.tabId, reason: 'check', kind: 'captcha', ref: 'e12' }))
    await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
    await settle(QUIET + COUNT + 250)
    expect(autoEvents()).toHaveLength(0) // still there
    seen.look = undefined // "cannot tell" is never read as gone
    await settle(QUIET + 100)
    expect(autoEvents()).toHaveLength(0)
    seen.look = 'gone' // RULED 14 Dec 2026 (the team, SECFIX2): a page can remove the element the agent pointed at; with the detector still seeing the check this must not continue
    await settle(QUIET + COUNT + 300)
    expect(autoEvents()).toHaveLength(0)
    expect(waiting.done).toBe(false)
    solved(mine.tabId) // the check detector itself no longer finds a check, on the original address
    await h.waitFor(() => waiting.done, 2500)
    expect(waiting.result?.ok).toBe(true)
  })
})

describe('AUTO1: a sign-in needs both the form gone and the address changed', () => {
  it('address changed but the sign-in wall is still seen: no continue', async () => {
    const { h, run, mine, call, go, autoEvents, resolved } = await rig()
    const waiting = resolved(call({ tabId: mine.tabId, reason: 'Please sign in', kind: 'login' }))
    await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
    await settle(50)
    go(mine.tabId, 'https://shop.test/two-step')
    await settle(QUIET + COUNT + 300)
    expect(autoEvents()).toHaveLength(0)
    expect(waiting.done).toBe(false)
    h.rt.handback(run.id, mine.tabId)
    await h.waitFor(() => waiting.done)
  })

  it('the wall is gone but the address did not change: no continue', async () => {
    const { h, run, mine, call, wall, autoEvents, resolved } = await rig()
    const waiting = resolved(call({ tabId: mine.tabId, reason: 'Please sign in', kind: 'login' }))
    await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
    await settle(50)
    wall.state = 'clear'
    await settle(QUIET + COUNT + 400)
    expect(autoEvents()).toHaveLength(0)
    expect(waiting.done).toBe(false)
    h.rt.handback(run.id, mine.tabId)
    await h.waitFor(() => waiting.done)
  })

  it('all of it: the form is gone (the detector says so now), the address changed, the person worked in the tab: countdown, then on (cookies are not consulted)', async () => {
    const { h, run, mine, call, go, wall, resolved } = await rig()
    const waiting = resolved(call({ tabId: mine.tabId, reason: 'Please sign in', kind: 'login' }))
    await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
    await settle(50)
    h.host.fireUserInput(mine.tabId) // RULED 14 Dec 2026 (founder: a sign-in continues by itself only with the person's own input and a session on the site, not on the page changing alone)
    go(mine.tabId, 'https://shop.test/account')
    wall.state = 'clear'
    await h.waitFor(() => waiting.done, 3000)
    expect(waiting.result?.ok).toBe(true)
  })
})

// SECFIX1 (independent review F2, 14 Dec 2026): "looks done" must not be something a page can arrange alone.
describe('SECFIX1: what the automatic continue needs as evidence (both ways)', () => {
  const quietFor = () => settle(QUIET + COUNT + 400)

  it('a robot check: the page moved to another address (a lockout page, a pushState to a clean path, another site) is NOT cleared, whatever the detector says', async () => {
    for (const to of ['https://shop.test/locked', 'https://shop.test/', 'https://other.test/ok']) {
      const { h, run, mine, call, go, solved, autoEvents, resolved } = await rig()
      const waiting = resolved(call({ tabId: mine.tabId, reason: 'check', kind: 'captcha' }))
      await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
      await settle(50)
      go(mine.tabId, to)
      solved(mine.tabId) // the detector reads no check on the new page: the page alone "cleared" it
      await quietFor()
      expect(autoEvents(), to).toHaveLength(0)
      expect(waiting.done, to).toBe(false)
      expect(run.takeoverFor(mine.tabId)).toBeTruthy() // the bar stays and waits for the person
      h.rt.handback(run.id, mine.tabId)
      await h.waitFor(() => waiting.done)
    }
  })

  it('a robot check that moved away and came back to the page the agent was on, with the check gone: continues', async () => {
    const { h, run, mine, call, go, solved, resolved } = await rig()
    const waiting = resolved(call({ tabId: mine.tabId, reason: 'check', kind: 'captcha' }))
    await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
    await settle(50)
    go(mine.tabId, 'https://shop.test/challenge')
    await settle(40)
    go(mine.tabId, 'https://shop.test/verify?step=3') // the original page (the query is not part of it)
    solved(mine.tabId)
    await h.waitFor(() => waiting.done, 3000)
    expect(waiting.result?.ok).toBe(true)
  })

  it('a sign-in: the form gone and the address moved, but the person never worked in the tab: no countdown (a hostile page can fake both)', async () => {
    const { h, run, mine, call, go, wall, autoEvents, resolved } = await rig()
    const waiting = resolved(call({ tabId: mine.tabId, reason: 'Please sign in', kind: 'login' }))
    await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
    await settle(50)
    go(mine.tabId, 'https://shop.test/account')
    wall.state = 'clear'
    await quietFor()
    expect(autoEvents()).toHaveLength(0)
    expect(waiting.done).toBe(false)
    h.rt.handback(run.id, mine.tabId)
    await h.waitFor(() => waiting.done)
  })

  it('a sign-in: the tab left for ANOTHER site: no countdown, even with the person\'s input and the form gone; back on the site it continues', async () => {
    const r = await rig()
    const waiting = r.resolved(r.call({ tabId: r.mine.tabId, reason: 'Please sign in', kind: 'login' }))
    await r.h.waitFor(() => r.run.takeoverFor(r.mine.tabId) !== undefined)
    await settle(50)
    r.h.host.fireUserInput(r.mine.tabId)
    r.go(r.mine.tabId, 'https://evil.test/welcome')
    r.wall.state = 'clear'
    await quietFor()
    expect(r.autoEvents()).toHaveLength(0)
    expect(waiting.done).toBe(false)
    r.go(r.mine.tabId, 'https://shop.test/account') // back on the site: now it is the person's finished sign-in
    await r.h.waitFor(() => waiting.done, 3000)
    expect(waiting.result?.ok).toBe(true)
  })

  it('"Not yet" still stops a sign-in countdown that had its evidence, and only Hand back continues from there', async () => {
    const { h, run, mine, call, go, wall, autoEvents, resolved } = await rig()
    const waiting = resolved(call({ tabId: mine.tabId, reason: 'Please sign in', kind: 'login' }))
    await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
    await settle(50)
    h.host.fireUserInput(mine.tabId)
    go(mine.tabId, 'https://shop.test/account')
    wall.state = 'clear'
    await h.waitFor(() => autoEvents().length === 1, 2000)
    expect(h.rt.holdAuto(run.id, mine.tabId)).toBe(true)
    await quietFor()
    expect(waiting.done).toBe(false)
    expect(autoEvents()).toHaveLength(1)
    h.rt.handback(run.id, mine.tabId)
    await h.waitFor(() => waiting.done)
    expect(waiting.result?.ok).toBe(true)
  })

  it('who ended the hand-over is recorded: the automatic continue says auto, the person\'s press says person, a core caller that says nothing is system', async () => {
    const r = await rig()
    const ask = (tab: string) => {
      const handed: { by?: 'person' | 'auto' | 'system' } = {}
      const p = r.h.rt.takeover.requestHelp(r.run, 'root', tab as never, 'captcha', new AbortController().signal, handed)
      return { handed, p }
    }
    // automatic
    const a = ask(r.mine.tabId)
    await r.h.waitFor(() => r.run.takeoverFor(r.mine.tabId) !== undefined)
    await settle(50)
    r.solved(r.mine.tabId)
    expect(await a.p).toBe('handed_back')
    expect(a.handed.by).toBe('auto')
    // the person
    const t2 = r.h.host.addTab('https://shop.test/verify?x=1')
    r.h.rt.tabs.claim(r.run, 'root', t2.tabId, 'owned')
    r.wall.byTab.set(t2.tabId, 'blocked')
    const b = ask(t2.tabId)
    await r.h.waitFor(() => r.run.takeoverFor(t2.tabId) !== undefined)
    r.h.rt.handback(r.run.id, t2.tabId)
    expect(await b.p).toBe('handed_back')
    expect(b.handed.by).toBe('person')
    // a core caller (a poll, a timer) that says nothing
    const t3 = r.h.host.addTab('https://shop.test/verify?x=2')
    r.h.rt.tabs.claim(r.run, 'root', t3.tabId, 'owned')
    r.wall.byTab.set(t3.tabId, 'blocked')
    const c = ask(t3.tabId)
    await r.h.waitFor(() => r.run.takeoverFor(t3.tabId) !== undefined)
    r.h.rt.takeover.handback(r.run, t3.tabId)
    expect(await c.p).toBe('handed_back')
    expect(c.handed.by).toBe('system')
  })
})

// SECFIX1 point 1: a hand-over made BECAUSE of a protective limit never arms the automatic continue, whatever the page does
describe('SECFIX1: a protective hand-over (noAuto) never counts down', () => {
  const ask = (r: Awaited<ReturnType<typeof rig>>, tab: string) => {
    const handed: { by?: 'person' | 'auto' | 'system'; declined?: boolean } = {}
    const p = r.h.rt.takeover.requestHelp(r.run, 'root', tab as never, 'login', new AbortController().signal, handed, undefined, { noAuto: true })
    return { handed, p, box: r.resolved(p as never) }
  }

  it.each([
    ['a lockout page', 'https://shop.test/locked'],
    ['a pushState to a clean path', 'https://shop.test/'],
    ['another site', 'https://other.test/welcome'],
  ])('on %s: form gone, person typed, session present, page quiet: still no countdown, the bar stays', async (_name, to) => {
    const r = await rig()
    const a = ask(r, r.mine.tabId)
    await r.h.waitFor(() => r.run.takeoverFor(r.mine.tabId) !== undefined)
    await settle(60)
    r.h.host.fireUserInput(r.mine.tabId)
    r.go(r.mine.tabId, to)
    r.wall.state = 'clear'
    await settle(QUIET + COUNT + 500)
    expect(r.autoEvents()).toHaveLength(0)
    expect(r.handBack).not.toHaveBeenCalled()
    expect(a.box.done).toBe(false)
    expect(r.run.takeoverFor(r.mine.tabId)).toBeTruthy()
    r.h.rt.handback(r.run.id, r.mine.tabId) // only the person's press ends it
    expect(await a.p).toBe('handed_back')
    expect(a.handed.by).toBe('person')
  })

  it('for contrast: the same page, the same input, but an ordinary sign-in hand-over (no limiter): it does count down', async () => {
    const r = await rig()
    const waiting = r.resolved(r.call({ tabId: r.mine.tabId, reason: 'Please sign in', kind: 'login' }))
    await r.h.waitFor(() => r.run.takeoverFor(r.mine.tabId) !== undefined)
    await settle(60)
    r.h.host.fireUserInput(r.mine.tabId)
    r.go(r.mine.tabId, 'https://shop.test/')
    r.wall.state = 'clear'
    await r.h.waitFor(() => waiting.done, 3000)
    expect(waiting.result?.ok).toBe(true)
  })
})

// SECFIX2 (second review, 14 Dec 2026): a sign-in wall still shown blocks the countdown, the pointed element is not the evidence for a robot check, and the model is told only what was seen
describe('SECFIX2: the wall detector decides, and the model is told the truth', () => {
  it('a two-step sign-in: the password page is a wall again, so no countdown starts while it is shown, however long the person is idle; when no wall is left it continues', async () => {
    const r = await rig()
    const waiting = r.resolved(r.call({ tabId: r.mine.tabId, reason: 'Please sign in', kind: 'login' }))
    await r.h.waitFor(() => r.run.takeoverFor(r.mine.tabId) !== undefined)
    await settle(50)
    r.h.host.fireUserInput(r.mine.tabId) // the e-mail page is done
    r.go(r.mine.tabId, 'https://shop.test/signin/password')
    r.wall.state = 'clear' // the detector sees nothing for a moment between the two pages: "looks done" is set
    await r.h.waitFor(() => (r.run.takeoverFor(r.mine.tabId)?.ready ?? false) === true, 1500)
    r.wall.state = 'blocked' // the password page: the sign-in wall is back
    await settle(QUIET + COUNT + 500) // longer than the 7.5 s of the real timings, scaled
    expect(r.autoEvents()).toHaveLength(0)
    expect(waiting.done).toBe(false)
    r.go(r.mine.tabId, 'https://shop.test/account') // the person signed in: no wall left on the tab
    r.wall.state = 'clear'
    await r.h.waitFor(() => waiting.done, 3000)
    expect(waiting.result?.ok).toBe(true)
  })

  it('a sign-in whose wall is still shown never counts down, with everything else in place (the detector is asked every look)', async () => {
    const r = await rig()
    const waiting = r.resolved(r.call({ tabId: r.mine.tabId, reason: 'Please sign in', kind: 'login' }))
    await r.h.waitFor(() => r.run.takeoverFor(r.mine.tabId) !== undefined)
    await settle(50)
    r.h.host.fireUserInput(r.mine.tabId)
    r.go(r.mine.tabId, 'https://shop.test/account')
    r.wall.state = 'blocked'
    await settle(QUIET + COUNT + 500)
    expect(r.autoEvents()).toHaveLength(0)
    expect(waiting.done).toBe(false)
    r.h.rt.handback(r.run.id, r.mine.tabId)
    await r.h.waitFor(() => waiting.done)
  })

  it('a robot check the detector never saw (it cannot tell): the pointed element missing does not continue it', async () => {
    const r = await rig()
    r.wall.state = undefined // no answer from the detector: the check was never seen, so it is never seen gone
    const deps = (r.h.rt.takeover as unknown as { deps: Record<string, unknown> }).deps
    deps.pointOut = async (_r: unknown, _t: string, ref: string | undefined) => (ref === 'e12' ? { ref: 'e12', frameId: 'f1' } : undefined)
    deps.look = async () => 'gone'
    const waiting = r.resolved(r.call({ tabId: r.mine.tabId, reason: 'check', kind: 'captcha', ref: 'e12' }))
    await r.h.waitFor(() => r.run.takeoverFor(r.mine.tabId) !== undefined)
    await settle(QUIET + COUNT + 500)
    expect(r.autoEvents()).toHaveLength(0)
    expect(waiting.done).toBe(false)
    r.h.rt.handback(r.run.id, r.mine.tabId)
    await r.h.waitFor(() => waiting.done)
  })

  it('what the model is told: after an automatic continue the check is "no longer shown", never "the user completed it"; the person\'s own press keeps the old sentence', async () => {
    const r = await rig()
    const auto = r.resolved(r.call({ tabId: r.mine.tabId, reason: 'check', kind: 'captcha' }))
    await r.h.waitFor(() => r.run.takeoverFor(r.mine.tabId) !== undefined)
    await settle(50)
    r.solved(r.mine.tabId)
    await r.h.waitFor(() => auto.done, 3000)
    const said = JSON.stringify(auto.result)
    expect(said).toMatch(/no longer shows a human check/)
    expect(said).toMatch(/cannot confirm that they completed the check/)
    expect(said).not.toMatch(/The user handed control back|completed it|signed in themselves/)
    // a sign-in, the same
    r.wall.byTab.delete(r.mine.tabId)
    r.wall.state = 'blocked'
    const login = r.resolved(r.call({ tabId: r.mine.tabId, reason: 'Please sign in', kind: 'login' }))
    await r.h.waitFor(() => r.run.takeoverFor(r.mine.tabId) !== undefined)
    await settle(120) // the detector saw the sign-in form first
    r.h.host.fireUserInput(r.mine.tabId)
    r.go(r.mine.tabId, 'https://shop.test/account')
    r.wall.state = 'clear'
    await r.h.waitFor(() => login.done, 3000)
    expect(JSON.stringify(login.result)).toMatch(/no longer shows a sign-in form and has moved on/)
    expect(JSON.stringify(login.result)).not.toMatch(/The user handed control back|signed in themselves/)
    // the person's press
    r.wall.state = 'blocked'
    const person = r.resolved(r.call({ tabId: r.mine.tabId, reason: 'check', kind: 'captcha' }))
    await r.h.waitFor(() => r.run.takeoverFor(r.mine.tabId) !== undefined)
    r.h.rt.handback(r.run.id, r.mine.tabId)
    await r.h.waitFor(() => person.done)
    expect(JSON.stringify(person.result)).toMatch(/The user handed control back/)
  })
})

describe('AUTO1: a code never continues by itself; neither does "something else"', () => {
  for (const kind of ['2fa', 'other'] as const) {
    it(`kind ${kind}: the address moves, the wall is gone, the tab is quiet: still only the button`, async () => {
      const { h, run, mine, call, go, wall, autoEvents, resolved } = await rig()
      if (kind === 'other') await call({ tabId: mine.tabId, reason: 'help', kind }) // the first "other" of a run is turned back once (nothing to do for the person that the agent's tools do not do)
      const waiting = resolved(call({ tabId: mine.tabId, reason: 'help', kind }))
      await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
      await settle(50)
      go(mine.tabId, 'https://shop.test/account')
      wall.state = 'clear'
      await settle(QUIET + COUNT + 500)
      expect(autoEvents()).toHaveLength(0)
      expect(waiting.done).toBe(false)
      h.rt.handback(run.id, mine.tabId)
      await h.waitFor(() => waiting.done)
    })
  }
})

describe('AUTO1: a hand-over covers the task, not one tab', () => {
  it('holds the other tabs of the task that show the wall too, and counts down only when none shows its mark', async () => {
    const { h, run, mine, more, call, wall, autoEvents, resolved } = await rig(2)
    const [b, c] = more as [(typeof more)[number], (typeof more)[number]]
    wall.byTab.set(mine.tabId, 'blocked')
    wall.byTab.set(b.tabId, 'blocked')
    wall.byTab.set(c.tabId, 'clear') // this one shows no wall: it is not held
    const waiting = resolved(call({ tabId: mine.tabId, reason: 'check', kind: 'captcha' }))
    await h.waitFor(() => run.takeoverFor(mine.tabId) !== undefined)
    await h.waitFor(() => run.takeoverFor(b.tabId) !== undefined, 1500)
    expect(run.takeoverFor(c.tabId)).toBeUndefined()
    // the bar shows on each blocked tab
    await h.waitFor(() => h.host.indicators.some((i) => i.tabId === b.tabId && i.mode === 'user_control'))
    // the person clears the first tab; the second still shows its wall: no countdown
    wall.byTab.set(mine.tabId, 'clear') // RULED 14 Dec 2026 (founder: a check is cleared when it is gone from its own page, not when the address moved)
    await settle(QUIET + COUNT + 300)
    expect(autoEvents()).toHaveLength(0)
    expect(waiting.done).toBe(false)
    // then the second: now the whole task is clear
    wall.byTab.set(b.tabId, 'clear')
    await h.waitFor(() => autoEvents().length > 0, 1500)
    await h.waitFor(() => waiting.done, 2000)
    expect(waiting.result?.ok).toBe(true)
    // handing back hands back the whole hand-over
    expect(run.takeoverFor(mine.tabId)).toBeUndefined()
    expect(run.takeoverFor(b.tabId)).toBeUndefined()
  })

  it('the button on any tab of the hand-over hands back all of them', async () => {
    const { h, run, mine, more, call, wall, resolved } = await rig(1)
    const [b] = more as [(typeof more)[number]]
    wall.byTab.set(b.tabId, 'blocked')
    const waiting = resolved(call({ tabId: mine.tabId, reason: 'check', kind: 'captcha' }))
    await h.waitFor(() => run.takeoverFor(b.tabId) !== undefined, 1500)
    h.rt.handback(run.id, b.tabId)
    await h.waitFor(() => waiting.done)
    expect(run.takeoverFor(mine.tabId)).toBeUndefined()
    expect(run.takeoverFor(b.tabId)).toBeUndefined()
  })
})

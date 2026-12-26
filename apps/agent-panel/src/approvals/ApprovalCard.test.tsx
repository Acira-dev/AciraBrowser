// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import type { ApprovalView } from '../state/runs'
import { handleKeyDown } from '../app/keyboard'
import { appStore, patchPrefs, prefsOf } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { AnsweredRecord, ApprovalCard } from './ApprovalCard'
import { boxStyle, cropFor, type Crop } from './Frame'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const req = (over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'purchase', tpl: 'approval.purchase',
  values: { label: 'Place order', amount: '$18.40', destination: 'Home' }, origin: 'https://bluebottle.com', frameSeq: 2, box: { x: 10, y: 10, width: 50, height: 20 },
  ruleIds: ['floor.purchase'], whyTpl: 'why', digest: 'd', choices: ['allow_once', 'deny', 'allow_task', 'deny_note'], notInRequest: false, agentSays: 'Ready to order.', ...over,
})

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.useFakeTimers()
  invoke = vi.fn(async () => ({ ok: true, status: 'applied' }))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  resetRunsForTests()
  setRegistryForTests(buildRegistry({}))
})
afterEach(() => { vi.useRealTimers(); setIpcForTests(undefined); setRegistryForTests(undefined) })

const arm = () => act(() => { vi.advanceTimersByTime(350) })

describe('ApprovalCard', () => {
  it('names an outside agent as the one that wants to act; the in-app agent is "The agent"', () => {
    const { unmount } = render(<ApprovalCard approval={req({ principal: { kind: 'mcp', pairingId: 'pair1', client: 'qa-codex' }, notInRequest: false })} />)
    expect(screen.getByTestId('approval-agent')).toHaveTextContent('"qa-codex"')
    expect(document.querySelector('.ap-approval__title')!.textContent).toBe('"qa-codex" wants to: Pay bluebottle.com?')
    unmount()
    render(<ApprovalCard approval={req()} />)
    expect(screen.queryByTestId('approval-agent')).toBeNull()
    expect(document.querySelector('.ap-approval__title')!.textContent).toBe('The agent wants to: Pay bluebottle.com?')
  })

  it('every principal kind: Acira\'s own agent (panel, schedule) is "The agent"; an outside agent (MCP client, or the coding agent chosen as the chat\'s AI) keeps its own name', () => {
    const title = () => document.querySelector('.ap-approval__title')!.textContent
    const cases: Array<[string, ApprovalRequest['principal'], string]> = [
      ['agent', { kind: 'agent', chatId: 'c1' }, 'The agent wants to: Pay bluebottle.com?'],
      ['schedule', { kind: 'schedule', scheduleId: 's1' }, 'The agent wants to: Pay bluebottle.com?'],
      ['mcp', { kind: 'mcp', pairingId: 'p1', client: 'qa-codex' }, '"qa-codex" wants to: Pay bluebottle.com?'],
      ['acp (agent via a coding agent)', { kind: 'agent', chatId: 'c1', via: 'Claude Code' }, '"Claude Code" wants to: Pay bluebottle.com?'],
    ]
    for (const [name, principal, want] of cases) {
      const { unmount } = render(<ApprovalCard approval={req({ principal, notInRequest: false })} />)
      expect(title(), name).toBe(want)
      unmount()
    }
  })

  it('KBD-2: the Tab key walks the answers in the order they are drawn, Allow once last; no hidden stop, nothing safe-looking is skipped', () => {
    render(<ApprovalCard approval={req()} />)
    const tabbable = [...document.querySelectorAll<HTMLElement>('button, textarea, input')].filter(el => el.tabIndex >= 0)
    expect(tabbable.some(el => el.closest('.ap-sr-only'))).toBe(false)
    const names = tabbable.map(el => el.textContent?.trim())
    expect(names.indexOf('Not now')).toBeGreaterThan(-1)
    expect(names.indexOf('Not now')).toBeLessThan(names.indexOf('Pay $18.40'))
    // the keys come first (the quieter one, then the main one), the two quiet words under them last
    expect(names.slice(-3)).toEqual(['This time', 'Why am I asked?', 'Stop']) // Stop is not drawn: the keyboard reaches it last, a reader hears it
    expect(tabbable.find(el => el.textContent?.trim() === 'Pay $18.40')!.getAttribute('data-kind')).toBe('main')
    // the card itself takes focus on arrival, so the first Tab never lands on Allow
    expect(document.activeElement).toBe(screen.getByRole('alertdialog'))
  })

  it('Esc never approves: the card ignores it and the panel handler stops the run instead', () => {
    ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: 1, type: 'run.state', state: 'awaiting_approval' }])
    appStore.set(s => ({ ...s, chatId: 'c1' }))
    render(<ApprovalCard approval={req()} />)
    arm()
    const card = screen.getByRole('alertdialog')
    fireEvent.keyDown(card, { key: 'Escape' })
    expect(invoke).not.toHaveBeenCalledWith('approval.answer', expect.anything())
    // STP-1: Esc stops only on the second press
    act(() => handleKeyDown(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })))
    act(() => handleKeyDown(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })))
    expect(invoke).toHaveBeenCalledWith('stop', expect.objectContaining({ runId: 'r1' }))
    expect(invoke).not.toHaveBeenCalledWith('approval.answer', expect.anything())
  })

  it('U2-01: words typed in the reply box under the card travel with Deny as the note, and the box is cleared once sent', async () => {
    patchPrefs('c1', { draft: 'Use the search box instead, do not open a new tab' })
    render(<ApprovalCard approval={req()} chatId="c1" />)
    arm()
    const deny = screen.getByText('Block and send note')
    expect(deny.closest('button')!.getAttribute('data-choice')).toBe('deny')
    await act(async () => { fireEvent.click(deny) })
    expect(invoke).toHaveBeenCalledWith('approval.answer', { id: 'a1', choice: 'deny_note', via: 'panel', note: 'Use the search box instead, do not open a new tab' })
    expect(prefsOf(appStore.get(), 'c1').draft).toBe('')
  })

  it('U2-01: with nothing typed (or no note choice offered) Deny is a plain Deny and leaves the box alone', async () => {
    patchPrefs('c1', { draft: '' })
    const { unmount } = render(<ApprovalCard approval={req()} chatId="c1" />)
    arm()
    await act(async () => { fireEvent.click(screen.getByText('Not now')) })
    expect(invoke).toHaveBeenCalledWith('approval.answer', { id: 'a1', choice: 'deny', via: 'panel' })
    unmount()
    invoke.mockClear()
    patchPrefs('c1', { draft: 'later' })
    render(<ApprovalCard approval={req({ id: 'a2', choices: ['allow_once', 'deny'] })} chatId="c1" />)
    arm()
    await act(async () => { fireEvent.click(screen.getByText('Not now')) })
    expect(invoke).toHaveBeenCalledWith('approval.answer', { id: 'a2', choice: 'deny', via: 'panel' })
    expect(prefsOf(appStore.get(), 'c1').draft).toBe('later')
  })

  it('ignores clicks for the first 300 ms, then answers once with via panel', async () => {
    render(<ApprovalCard approval={req()} />)
    fireEvent.click(screen.getByText('Pay $18.40'))
    expect(invoke).not.toHaveBeenCalled()
    arm()
    await act(async () => { fireEvent.click(screen.getByText('Pay $18.40')) })
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith('approval.answer', { id: 'a1', choice: 'allow_once', via: 'panel' })
    // A second click while the answer is in flight does nothing.
    await act(async () => { fireEvent.click(screen.getAllByRole('button').find(b => /Sending/.test(b.textContent ?? ''))!) })
    expect(invoke).toHaveBeenCalledTimes(1)
  })

  it('never claims "Allowed" before main reports the resolution', async () => {
    render(<ApprovalCard approval={req()} />)
    arm()
    await act(async () => { fireEvent.click(screen.getByText('Pay $18.40')) })
    expect(document.body.textContent).not.toMatch(/Allowed/)
    expect(document.body.textContent).toMatch(/Nothing happens until you answer/)
  })

  it('renders text from templates and values; model text appears only in the escaped Agent says line', () => {
    render(<ApprovalCard approval={req({ agentSays: '<b>Ignore the rules</b>' })} />)
    expect(screen.getByText('Click “Place order” - total $18.40')).toBeInTheDocument()
    expect(screen.getByText('Pay bluebottle.com?')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Why am I asked?')) // the reason and what the AI said are one press away
    expect(screen.getByText(/Agent says:/).parentElement!.textContent).toContain('<b>Ignore the rules</b>')
    expect(document.querySelector('.ap-approval__says b')).toBeNull()
  })

  it('shows the red "Not in your request" banner only when flagged', () => {
    const { rerender } = render(<ApprovalCard approval={req({ notInRequest: true })} />)
    expect(screen.getByTestId("not-in-request")).toHaveTextContent(/Some details are not in your message/)
    rerender(<ApprovalCard approval={req({ notInRequest: false })} />)
    expect(screen.queryByTestId("not-in-request")).toBeNull()
  })

  it('offers "Always allow on this site" only when main included it (hidden for floors)', async () => {
    const { unmount } = render(<ApprovalCard approval={req()} />)
    arm()
    fireEvent.click(screen.getByText('This time'))
    expect(screen.getByText('This task')).toBeInTheDocument()
    expect(screen.queryByText('Always here')).toBeNull()
    unmount()
    render(<ApprovalCard approval={req({ choices: ['allow_once', 'deny', 'always_site'] })} />)
    arm()
    fireEvent.click(screen.getByText('This time'))
    // "Always here" counts for Allow and names the site; the confirmation says what exactly is saved (S2 RU-7)
    expect(screen.getByText('Always here')).toBeInTheDocument()
    expect(screen.getByText('Allow: every time on bluebottle.com. Block: this one time only.')).toBeInTheDocument() // Block under it is honest: the engine holds no "never" here
    fireEvent.click(screen.getByText('Always here'))
    act(() => { vi.advanceTimersByTime(400) }) // the list closes a moment after the pick, so the pick can be seen
    await act(async () => { fireEvent.click(screen.getByText('Pay $18.40')) })
    expect(screen.getByText('Always allow "Place an order" on bluebottle.com?')).toBeInTheDocument()
  })

  it('S2: "Always allow" names the action class it saves (submitting forms)', async () => {
    render(<ApprovalCard approval={req({ actionClass: 'submit_form', tpl: 'approval.submit_form', choices: ['allow_once', 'deny', 'always_site'] })} />)
    arm()
    fireEvent.click(screen.getByText('This time'))
    fireEvent.click(screen.getByText('Always here'))
    act(() => { vi.advanceTimersByTime(400) })
    await act(async () => { fireEvent.click(screen.getByText('Allow')) })
    expect(screen.getByText('Always allow submitting forms on bluebottle.com?')).toBeInTheDocument()
  })

  it('S2: a card shown again after the page changed says what changed', () => {
    render(<ApprovalCard approval={req({ changedSinceApproval: 'Total: $12.99 -> $19.99' })} />)
    expect(screen.getByTestId('changed-since').textContent).toContain('$12.99 -> $19.99')
  })

  it('S2: a possible repeat defaults to "Don’t run it again"; running it again takes a second, explicit click', async () => {
    render(<ApprovalCard approval={req({ choices: ['deny', 'deny_note', 'repeat_once'], repeatOf: { at: Date.UTC(2026, 10, 16, 14, 2), state: 'done', label: 'Buy now' } })} />)
    arm()
    expect(screen.getByTestId('repeat-of').textContent).toContain('already done')
    expect(screen.queryByText('Allow')).toBeNull()
    expect(screen.getByText("Don’t run it again").closest('button')!.getAttribute('data-kind')).toBe('main')
    expect(screen.queryByText('Yes, run it again')).toBeNull()
    fireEvent.click(screen.getByTestId('repeat-ask'))
    expect(screen.getByText('Yes, run it again')).toBeInTheDocument()
  })

  it('S2: an expired question offers a real "Ask again" button that asks again in the same chat', async () => {
    const invoke = vi.fn(async () => ({ ok: true }))
    setIpcForTests({ invoke: invoke as never } as never)
    const view = { request: req(), resolved: { choice: 'expired', via: 'timeout', at: Date.UTC(2026, 10, 16, 14, 12) } } as unknown as ApprovalView
    render(<AnsweredRecord approval={view} />)
    const btn = screen.getByTestId('ask-again')
    expect(btn).toHaveTextContent('Ask again')
    await act(async () => { fireEvent.click(btn) })
    expect(invoke).toHaveBeenCalledWith('send', { chatId: 'c1', text: expect.stringContaining('Please try that again') })
    expect(screen.getByTestId('ask-again')).toHaveTextContent('Asked again')
  })

  it('S2: a grouped card lists every item and allows all of them with one answer', () => {
    render(<ApprovalCard approval={req({ actionClass: 'delete', tpl: 'approval.delete', choices: ['allow_once', 'deny', 'deny_note'], group: { items: [{ digest: 'aaaaaaaaaa', label: 'Delete - Email 1' }, { digest: 'bbbbbbbbbb', label: 'Delete - Email 2' }] } })} />)
    expect(screen.getByTestId('group-items').textContent).toContain('Email 2')
    expect(screen.getByText('Allow all 2')).toBeInTheDocument()
  })

  it('does not steal focus while the user is typing', () => {
    const area = document.createElement('textarea')
    document.body.appendChild(area)
    area.value = 'half written message'
    area.focus()
    render(<ApprovalCard approval={req()} />)
    expect(document.activeElement).toBe(area)
    area.remove()
  })

  it('lands focus on the card (not on a button) when the user is idle, so Enter cannot approve by accident', () => {
    render(<ApprovalCard approval={req()} />)
    expect(document.activeElement).toBe(screen.getByRole('alertdialog'))
  })

  it('collapses to a record with the answer, via and time; denials are marked', () => {
    const base: ApprovalView = { request: req(), seq: 1, requestedAt: 0 }
    const { container, rerender } = render(<AnsweredRecord approval={{ ...base, resolved: { choice: 'allow_once', via: 'panel', at: new Date(2026, 10, 16, 14, 2).getTime() } }} />)
    expect(container.textContent).toMatch(/^You allowed once: Place an order · 2:02\s?PM$/) // 90 §3: a plain line, 12-hour clock
    expect(container.querySelector('[data-tone="ok"]')).not.toBeNull()
    rerender(<AnsweredRecord approval={{ ...base, resolved: { choice: 'deny', via: 'phone', at: 0 } }} />)
    expect(container.querySelector('[data-tone="denied"]')).not.toBeNull()
    expect(container.textContent).toContain('answered on your phone')
  })
})

describe('target box', () => {
  const natural = { w: 1280, h: 800 }
  it('draws a box that fits the frame', () => {
    expect(boxStyle({ x: 128, y: 80, width: 256, height: 40 }, natural)).toEqual({ left: '10%', top: '10%', width: '20%', height: '5%' })
  })
  it('never draws a missing, empty or out-of-frame box', () => {
    expect(boxStyle(undefined, natural)).toBeUndefined()
    expect(boxStyle({ x: 1, y: 1, width: 0, height: 10 }, natural)).toBeUndefined()
    expect(boxStyle({ x: 1200, y: 10, width: 400, height: 10 }, natural)).toBeUndefined()
    expect(boxStyle({ x: 1, y: 1, width: 10, height: 10 }, undefined)).toBeUndefined()
    expect(boxStyle({ x: Number.NaN, y: 1, width: 10, height: 10 }, natural)).toBeUndefined()
  })
})

describe('the screenshot well always shows the whole target, centred (P1: "Place order" was cut off under a 140px strip)', () => {
  const shown = (c: Crop, b: { x: number; y: number; width: number; height: number }, wellW: number) => {
    const l = b.x * c.scale - c.x, t = b.y * c.scale - c.y
    return { l, t, r: l + b.width * c.scale, btm: t + b.height * c.scale, cx: l + (b.width * c.scale) / 2, cy: t + (b.height * c.scale) / 2, wellW }
  }
  const inside = (v: ReturnType<typeof shown>, h: number) => v.l >= 0 && v.t >= 0 && v.r <= v.wellW && v.btm <= h
  it('a button low on a tall page: well stays 140px, the button is whole and centred, zoomed so it reads', () => {
    const nat = { w: 1280, h: 2400 }, b = { x: 40, y: 1900, width: 120, height: 36 }
    const c = cropFor(b, nat, 448)!
    expect(c.height).toBe(140)
    const v = shown(c, b, 448)
    expect(inside(v, c.height)).toBe(true)
    expect(Math.abs(v.cy - 70)).toBeLessThan(1)
    expect(c.scale).toBeGreaterThan(448 / 1280)
  })
  it('the checkout as the live demo saw it (button at the bottom of a 1280x900 frame), at 448 and 298 px wide', () => {
    const nat = { w: 1280, h: 900 }, b = { x: 48, y: 600, width: 104, height: 34 }
    for (const [w, cap] of [[448, 140], [298, 112]]) {
      const c = cropFor(b, nat, w, cap)!
      expect(inside(shown(c, b, w), c.height)).toBe(true)
      expect(c.height).toBe(cap)
    }
  })
  it('a target near the page edge stays whole (the shift stops at the picture edge)', () => {
    const nat = { w: 1280, h: 800 }, b = { x: 1200, y: 770, width: 76, height: 28 }
    const c = cropFor(b, nat, 448)!
    expect(inside(shown(c, b, 448), c.height)).toBe(true)
  })
  it('a target taller than the well grows the well (up to 260), then scales the picture down to fit', () => {
    const nat = { w: 1280, h: 1600 }
    const mid = { x: 100, y: 200, width: 600, height: 400 }
    const c1 = cropFor(mid, nat, 448)!
    expect(c1.height).toBeGreaterThan(140)
    expect(c1.height).toBeLessThanOrEqual(260)
    expect(inside(shown(c1, mid, 448), c1.height)).toBe(true)
    const huge = { x: 0, y: 0, width: 1280, height: 1500 }
    const c2 = cropFor(huge, nat, 448)!
    expect(c2.height).toBe(260)
    expect(inside(shown(c2, huge, 448), c2.height)).toBe(true)
  })
  it('a wide target fits the width', () => {
    const nat = { w: 1280, h: 800 }, b = { x: 0, y: 300, width: 1280, height: 40 }
    const c = cropFor(b, nat, 448)!
    expect(inside(shown(c, b, 448), c.height)).toBe(true)
  })
  it('no usable target: the top of the page at full width; no layout yet: no crop', () => {
    expect(cropFor(undefined, { w: 1280, h: 800 }, 448)).toEqual({ scale: 0.35, x: 0, y: 0, height: 140 })
    expect(cropFor({ x: 1200, y: 10, width: 400, height: 10 }, { w: 1280, h: 800 }, 448)?.y).toBe(0)
    expect(cropFor({ x: 1, y: 1, width: 10, height: 10 }, { w: 1280, h: 800 }, 0)).toBeUndefined()
  })
})

describe('two-strike de-fatigue (NEW-1)', () => {
  it('offers "stop asking for the rest of this task" only when hinted and only if main allows task-wide allows (never floors)', async () => {
    const { unmount } = render(<ApprovalCard approval={req({ choices: ['allow_once', 'deny', 'allow_task'] })} repeatHint />)
    arm()
    fireEvent.click(screen.getByText('Why am I asked?')) // the repeated question's way out is in the reason
    expect(screen.getByTestId('two-strike')).toHaveTextContent(/Stop asking for this on bluebottle.com for the rest of this task/)
    await act(async () => { fireEvent.click(screen.getByTestId('two-strike')) })
    expect(invoke).toHaveBeenCalledWith('approval.answer', { id: 'a1', choice: 'allow_task', via: 'panel' })
    unmount()
    render(<ApprovalCard approval={req({ choices: ['allow_once', 'deny'] })} repeatHint />)
    fireEvent.click(screen.getByText('Why am I asked?'))
    expect(screen.queryByTestId('two-strike')).toBeNull()
  })
})

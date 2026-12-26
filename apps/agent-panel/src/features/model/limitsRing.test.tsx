// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// LIMUI1 (founder, 14 Dec: "display the limits of Acira and the limits of the agent itself ... two measures in one circle"): the limits ring at the model chip (outer arc = the AI's own limit, inner arc = Acira
// credits this period), the one card it opens, and what each kind of connection shows. Facts only: an AI that reports nothing has an empty track, a model on this computer has no AI row, never a number we do not have.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RingMark, UsageRing } from '@browser/features/usage/UsageRing'
import { arcToneOf, labelText, limitsOf, limitsSentence, loadUsage, readReports, setCredits, setFullViewOpener, setUsageTransport, type CreditsData } from '@browser/features/usage/usage'
import { setIpcForTests } from '../../ipc/client'
import type { ProviderInfo } from '../../ipc/types'
import { appStore } from '../../state/app'
import { tr } from '../../ui/tr'
import { ModelChip } from './ModelChip'

const NOW = Date.now()
const CIRC_OUT = 2 * Math.PI * 7, CIRC_IN = 2 * Math.PI * 4.2
const win = (o: Record<string, unknown> = {}) => ({ id: 'primary', label: { kind: 'hours', n: 5 }, scope: 'quota', unit: 'percent', usedFraction: 0.42, resetsAt: NOW + (2 * 60 + 10) * 60_000, ...o })
const weekly = (o: Record<string, unknown> = {}) => win({ id: 'secondary', label: { kind: 'weekly' }, usedFraction: 0.18, resetsAt: NOW + 4 * 86_400_000, ...o })
const report = (key: string, windows: unknown[], extra: Record<string, unknown> = {}) => ({ key, view: { state: 'ok', canRefresh: true, windows, ...extra } })
const credits = (o: Partial<CreditsData> = {}): CreditsData => ({ used: 3200, limit: 10000, held: 0, left: 6800, resetsAt: Date.UTC(2027, 0, 1, 12), ...o })
let answer: unknown
beforeEach(() => { answer = { reports: [] }; setUsageTransport(async () => answer); setIpcForTests({ invoke: (async () => undefined) as never }) })
afterEach(() => { cleanup(); vi.useRealTimers(); setUsageTransport(undefined); setCredits(undefined); setFullViewOpener(undefined); setIpcForTests(undefined) })
async function feed(reports: unknown[]) { answer = { reports }; await act(async () => { await loadUsage({ force: true, refresh: true }) }) }
const arcs = (c: ParentNode) => [...c.querySelectorAll<SVGCircleElement>('.us-ring__arc')]
const dash = (el: Element) => Number(el.getAttribute('stroke-dasharray')!.split(' ')[0])
const radii = (c: ParentNode) => arcs(c).map(a => Number(a.getAttribute('r')))
const tones = (c: ParentNode) => arcs(c).map(a => a.getAttribute('data-tone'))
const ring = (c: ParentNode) => c.querySelector<HTMLElement>('.us-ring')!
const openCard = (c: ParentNode) => { act(() => { fireEvent.click(ring(c)) }); return screen.getByTestId('limits-card') }

describe('the ring: its states', () => {
  it('both measures reported: two quiet arcs, the AI outside and Acira credits inside, no dot', async () => {
    await feed([report('p3', [win()])])
    setCredits(credits())
    const { container } = render(<UsageRing connection="p:p3" />)
    expect(radii(container)).toEqual([7, 4.2])
    expect(tones(container)).toEqual(['quiet', 'quiet'])
    expect(dash(arcs(container)[0]!)).toBeCloseTo(0.42 * CIRC_OUT, 3)
    expect(dash(arcs(container)[1]!)).toBeCloseTo(0.32 * CIRC_IN, 3)
    expect(container.querySelectorAll('.us-ring__track')).toHaveLength(2)
    expect(container.querySelector('.us-ring__dot')).toBeNull()
    expect(ring(container).dataset.tone).toBe('quiet')
  })

  it('the AI reports nothing: its arc is a faint empty track (never a value) and only the credits arc is drawn; so for a hosted agent that has not reported', async () => {
    await feed([{ key: 'xai', noReport: true }])
    setCredits(credits())
    const a = render(<UsageRing connection="p:xai" />)
    expect(radii(a.container)).toEqual([4.2])
    expect(a.container.querySelectorAll('.us-ring__outer .us-ring__track')).toHaveLength(1)
    expect(a.container.querySelector('.us-ring__outer .us-ring__arc')).toBeNull()
    a.unmount()
    const b = render(<UsageRing connection="a:codex" />) // no report at all yet (Codex before any number reached us)
    expect(radii(b.container)).toEqual([4.2])
    expect(b.container.querySelector('.us-ring__outer .us-ring__arc')).toBeNull()
  })

  it('colours come late: quiet under 75 %, caution from 75 %, warning from 90 %; reached closes the arc and adds the dot', async () => {
    expect([0.1, 0.74, 0.75, 0.89, 0.9, 0.99, 1].map(f => arcToneOf(f))).toEqual(['quiet', 'quiet', 'caution', 'caution', 'warning', 'warning', 'limit'])
    for (const [f, tone] of [[0.74, 'quiet'], [0.75, 'caution'], [0.9, 'warning']] as const) {
      await feed([report('p3', [win({ usedFraction: f })])])
      const { container, unmount } = render(<UsageRing connection="p:p3" />)
      expect(tones(container), String(f)).toEqual([tone])
      expect(container.querySelector('.us-ring__dot'), String(f)).toBeNull()
      unmount()
    }
    // the AI's limit reached: the arc closes, the dot appears, the credits arc is untouched
    await feed([report('p3', [win({ usedFraction: 1 })], { limitReached: true })])
    setCredits(credits())
    const { container } = render(<UsageRing connection="p:p3" />)
    expect(tones(container)).toEqual(['limit', 'quiet'])
    expect(dash(arcs(container)[0]!)).toBeCloseTo(CIRC_OUT, 3)
    expect(container.querySelector('.us-ring__dot')).not.toBeNull()
    expect(ring(container).dataset.tone).toBe('limit')
    expect(ring(container).hasAttribute('data-reached')).toBe(true)
  })

  it('the vendor saying "reached" closes the arc even when its number reads lower; Acira credits at none left do the same on the inner arc', async () => {
    await feed([report('p3', [win({ usedFraction: 0.8 })], { limitReached: true })])
    const a = render(<UsageRing connection="p:p3" />)
    expect(tones(a.container)).toEqual(['limit'])
    expect(dash(arcs(a.container)[0]!)).toBeCloseTo(CIRC_OUT, 3)
    a.unmount()
    await feed([report('p3', [win({ usedFraction: 0.3 })])])
    setCredits(credits({ used: 10000, left: 0 }))
    const b = render(<UsageRing connection="p:p3" />)
    expect(tones(b.container)).toEqual(['quiet', 'limit'])
    expect(dash(arcs(b.container)[1]!)).toBeCloseTo(CIRC_IN, 3)
    expect(b.container.querySelector('.us-ring__dot')).not.toBeNull()
  })

  it('a model on this computer has no limit: only the credits arc, at the outer radius, and no AI track', async () => {
    await feed([{ key: 'local1', noReport: true, local: true }])
    setCredits(credits({ used: 9100, left: 900 }))
    const { container } = render(<UsageRing connection="p:local1" />)
    expect(radii(container)).toEqual([7])
    expect(tones(container)).toEqual(['warning'])
    expect(container.querySelectorAll('.us-ring__track')).toHaveLength(1)
    expect(container.querySelector('.us-ring__inner')).toBeNull()
  })

  it('no credits (signed out): the single AI ring exactly as before; nothing at all when neither exists', async () => {
    await feed([report('p3', [win()]), { key: 'xai', noReport: true }, { key: 'local1', noReport: true, local: true }])
    const a = render(<UsageRing connection="p:p3" />)
    expect(radii(a.container)).toEqual([7])
    expect(a.container.querySelector('.us-ring__arc')!.getAttribute('stroke-width')).toBe('1.6')
    a.unmount()
    const b = render(<><UsageRing connection="p:xai" /><UsageRing connection="p:local1" /><UsageRing connection="a:codex" /></>)
    expect(b.container.querySelector('.us-ring')).toBeNull()
  })

  it('a stale reading greys the AI arc only; the credits arc stays', async () => {
    await feed([{ key: 'p3', view: { state: 'stale', updatedAt: Date.now() - 14 * 60_000, canRefresh: true, windows: [win()] } }])
    setCredits(credits())
    const { container } = render(<UsageRing connection="p:p3" />)
    expect(container.querySelector('.us-ring__outer')!.hasAttribute('data-stale')).toBe(true)
    expect(container.querySelector('.us-ring__inner')!.hasAttribute('data-stale')).toBe(false)
    expect(container.querySelector('.us-sr')!.textContent).toMatch(/updated 14 min ago/)
  })

  it('inside a menu row the ring is the AI\'s own arc alone: no credits, no card', async () => {
    await feed([report('p3', [win()])])
    setCredits(credits())
    const { container } = render(<UsageRing connection="p:p3" inline />)
    expect(radii(container)).toEqual([7])
    act(() => { fireEvent.click(ring(container)) })
    expect(screen.queryByTestId('limits-card')).toBeNull()
  })

  it('RingMark: a faint empty outer track when it has no fraction; a sliver for 1 %; the dot only when asked', () => {
    const { container } = render(<><RingMark tone="quiet" inner={{ fraction: 0.01, tone: 'quiet' }} reached /><RingMark fraction={0.5} tone="caution" /></>)
    const first = container.querySelectorAll('svg')[0]!
    expect(first.querySelector('.us-ring__outer .us-ring__arc')).toBeNull()
    expect(dash(first.querySelector('.us-ring__arc--in')!)).toBeGreaterThan(0)
    expect(first.querySelector('.us-ring__dot')).not.toBeNull()
    expect(container.querySelectorAll('svg')[1]!.querySelector('.us-ring__dot')).toBeNull()
  })

  it('the chip\'s description says both measures in one sentence', async () => {
    await feed([report('p3', [win(), weekly()])])
    setCredits(credits())
    const { container } = render(<button><UsageRing connection="p:p3" /></button>)
    const text = document.getElementById(container.querySelector('button')!.getAttribute('aria-describedby')!)!.textContent!
    expect(text).toMatch(/^Usage: Acira credits: 3,200 of 10,000 used · 5-hour limit: 42% used · resets /)
  })
})

describe('the card', () => {
  const FULL = [report('p3', [win(), weekly()])]
  it('a click on the ring opens ONE frosted card: "Acira credits" (used of the total, left, reset day) and "<AI> limit" (each window with its reset), one link', async () => {
    await feed(FULL)
    setCredits(credits({ held: 200, used: 3400, left: 6600 }))
    setFullViewOpener(() => undefined)
    const { container } = render(<UsageRing connection="p:p3" aiName="Claude" />)
    expect(screen.queryByTestId('limits-card')).toBeNull() // never opens by itself
    const card = openCard(container)
    expect(card).toHaveAttribute('role', 'dialog')
    expect(card).toHaveAccessibleName('Usage limits')
    expect(card.className).toMatch(/acira-panel/) // the one material of every floating surface
    expect(within(card).getByRole('heading', { name: 'Acira credits' })).toBeInTheDocument()
    expect(within(card).getByText('3,400 of 10,000 used')).toBeInTheDocument()
    expect(within(card).getByText(/^6,600 left · resets /)).toBeInTheDocument()
    expect(within(card).getByText('200 held for running tasks')).toBeInTheDocument()
    expect(within(card).getByRole('heading', { name: 'Claude limit' })).toBeInTheDocument()
    expect(within(card).getByText('5-hour limit')).toBeInTheDocument()
    expect(within(card).getByText('Weekly limit')).toBeInTheDocument()
    expect(within(card).getByText('42% used')).toBeInTheDocument()
    expect(within(card).getByText('18% used')).toBeInTheDocument()
    expect(within(card).getByText('Resets in 2 h 10 min')).toBeInTheDocument()
    expect(within(card).getAllByRole('progressbar').map(b => b.getAttribute('aria-valuenow'))).toEqual(['34', '42', '18'])
    expect(within(card).getAllByRole('button')).toHaveLength(1)
    expect(within(card).getByRole('button', { name: 'See full usage' })).toBeInTheDocument()
    expect(document.querySelectorAll('[data-testid="limits-card"]')).toHaveLength(1)
  })

  it('what the AI does not report is said so: "Not reported by Claude" (and "No limit is close" for per-minute limits far from reached); never a number', async () => {
    await feed([{ key: 'p3', noReport: true }, { key: 'oa', view: { state: 'ok', canRefresh: false, windows: [win({ id: 'requests', scope: 'rate', label: { kind: 'requests' }, usedFraction: 0.1 })] } }])
    setCredits(credits())
    const a = render(<UsageRing connection="p:p3" aiName="Claude" />)
    const card = openCard(a.container)
    expect(within(card).getByText('Not reported by Claude')).toBeInTheDocument()
    expect(within(card).getAllByRole('progressbar')).toHaveLength(1) // the credits bar alone
    a.unmount()
    const b = render(<UsageRing connection="p:oa" aiName="OpenAI" />)
    expect(within(openCard(b.container)).getByText('No limit is close to being reached')).toBeInTheDocument()
  })

  it('a model on this computer: the credits row and nothing about an AI limit; with no name the row says "AI limit"', async () => {
    await feed([{ key: 'local1', noReport: true, local: true }, { key: 'xai', noReport: true }])
    setCredits(credits())
    const a = render(<UsageRing connection="p:local1" aiName="Ollama" />)
    const card = openCard(a.container)
    expect(within(card).getByRole('heading', { name: 'Acira credits' })).toBeInTheDocument()
    expect(within(card).queryByText(/limit$/)).toBeNull()
    expect(within(card).queryByText(/Not reported/)).toBeNull()
    a.unmount()
    const b = render(<UsageRing connection="p:xai" />)
    const generic = openCard(b.container)
    expect(within(generic).getByRole('heading', { name: 'AI limit' })).toBeInTheDocument()
    expect(within(generic).getByText('Not reported by this AI')).toBeInTheDocument()
  })

  it('reached limits are said in words, not only in colour', async () => {
    await feed([report('p3', [win({ usedFraction: 1 })], { limitReached: true })])
    setCredits(credits({ used: 10000, left: 0 }))
    const { container } = render(<UsageRing connection="p:p3" aiName="Claude" />)
    const card = openCard(container)
    expect(within(card).getAllByText('Limit reached')).toHaveLength(2)
    expect(card.querySelector('[data-kind="credits"]')!.getAttribute('data-tone')).toBe('limit')
    expect(card.querySelector('.us-bar[data-tone="limit"]')).not.toBeNull()
  })

  it('hover opens it after a short pause (not before), leaving closes it; touch does not hover', async () => {
    vi.useFakeTimers()
    await feed(FULL)
    setCredits(credits())
    const { container } = render(<UsageRing connection="p:p3" aiName="Claude" />)
    fireEvent.pointerEnter(ring(container))
    act(() => { vi.advanceTimersByTime(300) })
    expect(screen.queryByTestId('limits-card')).toBeNull()
    act(() => { vi.advanceTimersByTime(150) })
    expect(screen.getByTestId('limits-card')).toBeInTheDocument()
    fireEvent.pointerLeave(ring(container))
    act(() => { vi.advanceTimersByTime(300) })
    expect(screen.queryByTestId('limits-card')).toBeNull()
    // the pointer may travel from the ring onto the card without it closing
    fireEvent.pointerEnter(ring(container)); act(() => { vi.advanceTimersByTime(450) })
    const card = screen.getByTestId('limits-card')
    fireEvent.pointerLeave(ring(container)); fireEvent.pointerEnter(card)
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.getByTestId('limits-card')).toBeInTheDocument()
    fireEvent.pointerLeave(card); act(() => { vi.advanceTimersByTime(300) })
    expect(screen.queryByTestId('limits-card')).toBeNull()
    // never by itself
    act(() => { vi.advanceTimersByTime(5000) })
    expect(screen.queryByTestId('limits-card')).toBeNull()
    fireEvent.pointerEnter(ring(container), { pointerType: 'touch' })
    act(() => { vi.advanceTimersByTime(1000) })
    expect(screen.queryByTestId('limits-card')).toBeNull()
  })

  it('Escape closes it without reaching the panel (Esc is Stop there); a press outside closes it; a second click on the ring closes it', async () => {
    await feed(FULL)
    setCredits(credits())
    const reached = vi.fn()
    document.addEventListener('keydown', reached)
    const { container } = render(<UsageRing connection="p:p3" aiName="Claude" />)
    openCard(container)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByTestId('limits-card')).toBeNull()
    expect(reached).not.toHaveBeenCalled()
    openCard(container)
    fireEvent.pointerDown(document.body)
    expect(screen.queryByTestId('limits-card')).toBeNull()
    openCard(container)
    act(() => { fireEvent.click(ring(container)) })
    expect(screen.queryByTestId('limits-card')).toBeNull()
    // Escape with nothing open is not ours: it passes on (it is the panel's Stop)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(reached).toHaveBeenCalledTimes(1)
    document.removeEventListener('keydown', reached)
  })

  it('the one link opens the full view and closes the card; without an opener (the New Tab box) there is no link', async () => {
    await feed(FULL)
    setCredits(credits())
    const open = vi.fn()
    setFullViewOpener(open)
    const a = render(<UsageRing connection="p:p3" aiName="Claude" />)
    fireEvent.click(within(openCard(a.container)).getByRole('button', { name: 'See full usage' }))
    expect(open).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('limits-card')).toBeNull()
    a.unmount()
    setFullViewOpener(undefined)
    const b = render(<UsageRing connection="p:p3" aiName="Claude" />)
    expect(within(openCard(b.container)).queryByRole('button')).toBeNull()
  })

  it('keyboard: arriving at the chip with Tab shows the card; Tab goes into its link, Shift+Tab back; Escape closes; focus coming back after Escape from a menu shows nothing', async () => {
    vi.useFakeTimers()
    await feed(FULL)
    setCredits(credits())
    setFullViewOpener(() => undefined)
    const { container } = render(<button type="button" aria-label="Model">chip<UsageRing connection="p:p3" aiName="Claude" /></button>)
    const chip = container.querySelector('button')!
    // focus returned by code after the menu closed (the last key was Escape): nothing appears
    fireEvent.keyDown(window, { key: 'Escape' })
    act(() => chip.focus()); act(() => { vi.advanceTimersByTime(1000) })
    expect(screen.queryByTestId('limits-card')).toBeNull()
    act(() => chip.blur())
    // Tab onto the chip
    fireEvent.keyDown(window, { key: 'Tab' })
    act(() => chip.focus())
    act(() => { vi.advanceTimersByTime(450) })
    expect(screen.getByTestId('limits-card')).toBeInTheDocument()
    const link = screen.getByRole('button', { name: 'See full usage' })
    fireEvent.keyDown(chip, { key: 'Tab' })
    expect(document.activeElement).toBe(link)
    fireEvent.keyDown(link, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(chip)
    expect(screen.getByTestId('limits-card')).toBeInTheDocument()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByTestId('limits-card')).toBeNull()
  })
})

describe('on the model chip', () => {
  const CHAT = 'chat-1'
  const plan: ProviderInfo = { id: 'p3', kind: 'anthropic', model: 'claude-sonnet-5-5', hasKey: true, subscription: { id: 'claude', name: 'Claude', planLabel: 'Claude plan', status: 'connected', account: 'me@example.com' } }
  const setState = (providers: ProviderInfo[]) => appStore.set(s => ({ ...s, chatId: CHAT, providers, providersLoaded: true, prefs: {}, settings: { defaultProviderId: providers[0]?.id }, codingAgent: undefined }))

  it('a click on the ring shows the numbers and does not open the model menu; a click on the rest of the chip opens the menu and the card goes away; the chip keeps its own tooltip', async () => {
    setState([plan])
    await feed([report('p3', [win()])])
    setCredits(credits())
    render(<ModelChip chatId={CHAT} />)
    const chip = screen.getByRole('button', { name: /^Model:/ })
    expect(chip.getAttribute('title')).toBeTruthy()
    const ringEl = chip.querySelector<HTMLElement>('.us-ring')!
    expect(ringEl).not.toBeNull()
    act(() => { fireEvent.click(ringEl) })
    expect(screen.getByTestId('limits-card')).toBeInTheDocument()
    expect(within(screen.getByTestId('limits-card')).getByRole('heading', { name: 'Claude limit' })).toBeInTheDocument()
    expect(chip.getAttribute('aria-expanded')).toBe('false')
    await act(async () => { fireEvent.click(chip.querySelector('.ap-mdl-chip__name')!) })
    expect(chip.getAttribute('aria-expanded')).toBe('true')
    expect(screen.queryByTestId('limits-card')).toBeNull()
  })

  it('the chip\'s native tooltip is set aside while the pointer is on the ring and given back after', async () => {
    vi.useFakeTimers()
    setState([plan])
    await feed([report('p3', [win()])])
    render(<ModelChip chatId={CHAT} />)
    const chip = screen.getByRole('button', { name: /^Model:/ })
    const title = chip.getAttribute('title')!
    const ringEl = chip.querySelector<HTMLElement>('.us-ring')!
    fireEvent.pointerEnter(ringEl)
    expect(chip.hasAttribute('title')).toBe(false)
    fireEvent.pointerLeave(ringEl)
    expect(chip.getAttribute('title')).toBe(title)
  })
})

describe('words', () => {
  it('"Per-minute limit", never the word "token"', () => {
    const w = readReports({ reports: [{ key: 'k', view: { state: 'ok', canRefresh: false, windows: [win({ id: 't', scope: 'rate', label: { kind: 'tokens' }, usedFraction: 0.9 })] } }] }).get('k')!.view!.windows[0]!
    expect(labelText(tr as never, w)).toBe('Per-minute limit')
    expect(labelText(tr as never, w)).not.toMatch(/token/i)
  })

  it('the sentences of the model: both measures, or the one that exists', async () => {
    const m = limitsOf(readReports({ reports: [report('p3', [win()])] }).get('p3'), credits())
    expect(limitsSentence(tr as never, m, NOW)).toMatch(/^Acira credits: 3,200 of 10,000 used · 5-hour limit: 42% used · resets /)
    expect(limitsSentence(tr as never, limitsOf(undefined, credits()), NOW)).toBe('Acira credits: 3,200 of 10,000 used')
    expect(limitsOf(undefined, undefined).show).toBe(false)
    expect(limitsOf({ noReport: true, local: true }, undefined).show).toBe(false)
    expect(limitsOf({ noReport: true, local: true }, credits()).ai.state).toBe('none')
  })
})

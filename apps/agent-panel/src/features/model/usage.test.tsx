// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// USAGE (23 Nov): the ring at the model chip, the compact lines in the model menu, the bars in Settings > Models. They show what the provider reported and nothing else: no data, no ring.
import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { UsageLines } from '@browser/features/usage/UsageLines'
import { RingMark, UsageRing } from '@browser/features/usage/UsageRing'
import { loadUsage, readReports, setUsageTransport, shownWindows, toneOf, windowSentence, resetText, durationText } from '@browser/features/usage/usage'
import { tr } from '../../ui/tr'
import { UsageBars } from './UsageBars'

const NOW = Date.now()
const win = (o: Record<string, unknown>) => ({ id: 'primary', label: { kind: 'hours', n: 5 }, scope: 'quota', unit: 'percent', usedFraction: 0.62, resetsAt: NOW + (3 * 60 + 12) * 60_000, ...o })
let answer: unknown
let asked: Array<Record<string, unknown>>
beforeEach(() => { asked = []; answer = { reports: [] }; setUsageTransport(async r => { asked.push(r as never); return answer }) })
afterEach(() => { setUsageTransport(undefined) })

async function feed(reports: unknown[]) { answer = { reports }; await act(async () => { await loadUsage({ force: true, refresh: true }) }) }

describe('usage rules', () => {
  it('tones: quiet, caution from 80 %, limit only at 100 %', () => {
    expect([0.1, 0.79, 0.8, 0.99, 1].map(toneOf)).toEqual(['quiet', 'quiet', 'caution', 'caution', 'limit'])
  })
  it('a per-minute rate limit counts only once it is nearly reached; the most constrained window first', () => {
    const view = readReports({ reports: [{ key: 'k', view: { state: 'ok', canRefresh: false, windows: [win({ id: 'a', usedFraction: 0.3 }), win({ id: 'rate', scope: 'rate', label: { kind: 'requests' }, usedFraction: 0.5 }), win({ id: 'b', usedFraction: 0.7 }), win({ id: 'rate2', scope: 'rate', label: { kind: 'tokens' }, usedFraction: 0.9 })] } }] }).get('k')!.view!
    expect(shownWindows(view).map(w => w.id)).toEqual(['rate2', 'b', 'a'])
  })
  it('reads untrusted data defensively', () => {
    const out = readReports({ reports: [{ key: 7 }, { key: 'x', view: { windows: [{ id: 'p', label: { kind: 'hours', n: 'five' }, usedFraction: 9 }, { nonsense: true }], state: 'weird' } }] })
    expect(out.get('x')!.view).toMatchObject({ state: 'ok', windows: [{ id: 'p', usedFraction: 1 }] })
  })
  it('sentences: label, percent used, clock reset; relative reset; durations', () => {
    const w = readReports({ reports: [{ key: 'k', view: { state: 'ok', canRefresh: false, windows: [win({})] } }] }).get('k')!.view!.windows[0]!
    expect(windowSentence(tr as never, w, NOW)).toMatch(/^5-hour limit: 62% used · resets /)
    expect(resetText(tr as never, w, NOW)).toBe('resets in 3 h 12 min')
    expect(durationText(tr as never, 30_000)).toBe('under 1 min')
    expect(durationText(tr as never, 3 * 86_400_000 + 5 * 3_600_000)).toBe('3 d 5 h')
  })
})

describe('the ring', () => {
  it('draws nothing for a connection with no data, or with only data that has no fraction', async () => {
    await feed([{ key: 'p1', noReport: true }, { key: 'p2', view: { state: 'ok', canRefresh: false, windows: [win({ usedFraction: undefined, remaining: 3, unit: 'credits', label: { kind: 'credits' } })] } }])
    const { container } = render(<><UsageRing connection="p:p1" /><UsageRing connection="p:p2" /><UsageRing connection="p:nobody" /></>)
    expect(container.querySelector('.us-ring')).toBeNull()
  })
  it('shows the most constrained window: quiet at 62 %, caution at 85 %, limit at 100 %, with the sentence as its tooltip and description', async () => {
    await feed([
      { key: 'low', view: { state: 'ok', canRefresh: true, windows: [win({}), win({ id: 'secondary', label: { kind: 'weekly' }, usedFraction: 0.2 })] } },
      { key: 'mid', view: { state: 'ok', canRefresh: true, windows: [win({ usedFraction: 0.85 })] } },
      { key: 'top', view: { state: 'ok', canRefresh: true, limitReached: true, windows: [win({ usedFraction: 1 })] } },
    ])
    const { container } = render(<><button><UsageRing connection="p:low" /></button><UsageRing connection="p:mid" /><UsageRing connection="p:top" /></>)
    const rings = [...container.querySelectorAll<HTMLElement>('.us-ring')]
    expect(rings.map(r => r.dataset.tone)).toEqual(['quiet', 'caution', 'limit'])
    // RULED 14 Dec 2026 (founder: the limits card replaces the ring's native tooltip, so the sentence is the ring's description only)
    expect(rings[0]!.querySelector('.us-sr')!.textContent).toMatch(/^Usage: 5-hour limit: 62% used · resets /)
    // the chip's own accessible name is untouched; the sentence is its description
    const button = container.querySelector('button')!
    expect(button.getAttribute('aria-describedby')).toBeTruthy()
    expect(document.getElementById(button.getAttribute('aria-describedby')!)!.textContent).toMatch(/62% used/)
    expect(container.querySelector('svg[data-tone="quiet"] .us-ring__arc')!.getAttribute('stroke-dasharray')).toMatch(/^\d/)
  })
  it('a stale reading is greyed and says how old it is', async () => {
    await feed([{ key: 's', view: { state: 'stale', updatedAt: Date.now() - 14 * 60_000, canRefresh: true, windows: [win({})] } }])
    const { container } = render(<UsageRing connection="p:s" />)
    expect(container.querySelector('.us-ring')!.hasAttribute('data-stale')).toBe(true)
    expect(container.querySelector('.us-sr')!.textContent).toMatch(/updated 14 min ago/)
  })
  it('RingMark draws a closed ring at 100 % and a sliver for 1 %', () => {
    const { container } = render(<><RingMark fraction={1} tone="limit" /><RingMark fraction={0.01} tone="quiet" /></>)
    const dash = [...container.querySelectorAll('.us-ring__arc')].map(c => c.getAttribute('stroke-dasharray')!.split(' ').map(Number))
    expect(dash[0]![0]).toBeCloseTo(2 * Math.PI * 7, 3)
    expect(dash[1]![0]).toBeGreaterThan(0)
  })
})

describe('the menu lines', () => {
  it('one compact line per window under the AI name, and one usage read when the menu opens', async () => {
    await feed([{ key: 'p1', view: { state: 'ok', canRefresh: true, windows: [win({}), win({ id: 'secondary', label: { kind: 'weekly' }, usedFraction: 0.1, resetsAt: NOW + 3 * 86_400_000 })] } }])
    asked = []
    render(<UsageLines connection="p:p1" />)
    expect(screen.getByText('5-hour limit')).toBeTruthy()
    expect(screen.getByText('Weekly limit')).toBeTruthy()
    // LEVELS: the compact bar: label, bar and number on one line; the reset time is the tooltip
    expect(document.querySelectorAll('.us-bar--compact [role="progressbar"]')).toHaveLength(2)
    expect(screen.getByText('62% used')).toBeTruthy()
    expect(document.querySelector('.us-bar--compact')!.getAttribute('title')).toBe('Resets in 3 h 12 min')
    await waitFor(() => expect(asked).toEqual([{ refresh: true }]))
  })
  it('renders nothing for a connection that reports nothing', async () => {
    await feed([{ key: 'p9', noReport: true }])
    const { container } = render(<UsageLines connection="p:p9" />)
    expect(container.querySelector('.us-lines')).toBeNull()
  })
})

describe('the Settings bars', () => {
  it('a slim progress bar per window with the numbers in words and a refresh control', async () => {
    await feed([{ key: 'sub-chatgpt-codex', view: { state: 'ok', canRefresh: true, windows: [win({}), win({ id: 'secondary', label: { kind: 'weekly' }, usedFraction: 0.91 })] } }])
    render(<UsageBars providerId="sub-chatgpt-codex" />)
    const bars = screen.getAllByRole('progressbar')
    expect(bars.map(b => b.getAttribute('aria-valuenow'))).toEqual(['91', '62'])
    expect(screen.getByText('91% used')).toBeTruthy()
    expect(screen.getAllByText('Resets in 3 h 12 min').length).toBeGreaterThan(0)
    expect(screen.getByText('Refresh usage')).toBeTruthy()
    expect(document.querySelector('.us-bar[data-tone="caution"]')).toBeTruthy()
  })
  it('stale: greyed with "updated 14 min ago"', async () => {
    await feed([{ key: 'k', view: { state: 'stale', updatedAt: Date.now() - 14 * 60_000, canRefresh: false, windows: [win({})] } }])
    const { container } = render(<UsageBars providerId="k" />)
    expect(container.querySelector('.ap-usage')!.hasAttribute('data-stale')).toBe(true)
    expect(screen.getByText('updated 14 min ago')).toBeTruthy()
  })
  it('a connection that never reports says so in one line; one that has not reported yet says when', async () => {
    await feed([{ key: 'local', noReport: true }, { key: 'key1' }])
    const a = render(<UsageBars providerId="local" />)
    expect(a.getByText('This connection doesn’t report usage.')).toBeTruthy()
    a.unmount()
    const b = render(<UsageBars providerId="key1" />)
    expect(b.getByText('Usage shows here after your first message.')).toBeTruthy()
  })
  it('a per-minute limit far from reached is not drawn', async () => {
    await feed([{ key: 'oa', view: { state: 'ok', canRefresh: false, windows: [win({ id: 'requests', scope: 'rate', label: { kind: 'requests' }, usedFraction: 0.1 })] } }])
    const { container } = render(<UsageBars providerId="oa" />)
    expect(container.querySelector('[role="progressbar"]')).toBeNull()
  })
})

describe('the reading when a chat view opens (after a restart)', () => {
  // module-level memory: one key per test, a connection is asked once per page load
  it('asks once, only for the connection in use, and asks the provider (refresh), never again on the next render', async () => {
    const { rerender } = render(<UsageRing connection="p:chatgpt-1" />)
    await waitFor(() => expect(asked).toEqual([{ refresh: true, keys: ['chatgpt-1'] }]))
    rerender(<UsageRing connection="p:chatgpt-1" />)
    render(<UsageRing connection="p:chatgpt-1" />)
    await act(async () => { await Promise.resolve() })
    expect(asked).toHaveLength(1)
  })
  it('asks nothing without a connection, for a hosted agent, or for a ring inside a menu row', async () => {
    render(<><UsageRing /><UsageRing connection="a:claude-code" /><UsageRing connection="p:in-menu" inline /></>)
    await act(async () => { await Promise.resolve() })
    expect(asked).toEqual([])
  })
  it('a reading request is not swallowed by a plain memory read already in flight', async () => {
    let release: (v: unknown) => void = () => undefined
    setUsageTransport(r => { asked.push(r as never); return asked.length === 1 ? new Promise(res => { release = res }) : Promise.resolve({ reports: [] }) })
    const plain = loadUsage({ force: true })
    const withRefresh = loadUsage({ refresh: true, keys: ['k2'] })
    release({ reports: [] })
    await act(async () => { await Promise.all([plain, withRefresh]) })
    expect(asked).toEqual([{}, { refresh: true, keys: ['k2'] }])
  })
})

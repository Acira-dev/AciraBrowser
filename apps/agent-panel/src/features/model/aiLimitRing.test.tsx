// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The founder's limits ring (14 Dec 2026) in the message box again: around the AI's logo, only when this AI reports a limit, at the limits ring's own colour points; its words are the tooltip's first line.
import { act, cleanup, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadUsage, setCredits, setUsageTransport } from '@browser/features/usage/usage'
import { setIpcForTests } from '../../ipc/client'
import type { ProviderInfo } from '../../ipc/types'
import { appStore } from '../../state/app'
import { tipTarget } from '../../ui/motion/d-tip'
import { AiButton } from './ModelChip'

const win = (o: Record<string, unknown> = {}) => ({ id: 'primary', label: { kind: 'hours', n: 5 }, scope: 'quota', unit: 'percent', usedFraction: 0.42, resetsAt: Date.now() + 130 * 60_000, ...o })
const provider = (o: Record<string, unknown> = {}) => ({ id: 'p3', kind: 'claude-subscription', label: 'Claude', model: 'claude-sonnet-5-5', hasKey: true, subscription: { status: 'ready' }, ...o }) as unknown as ProviderInfo
let answer: unknown
beforeEach(() => { answer = { reports: [] }; setUsageTransport(async () => answer); setIpcForTests({ invoke: (async () => undefined) as never }); appStore.set(s => ({ ...s, chatId: 'c1', providers: [provider()], defaultProviderId: 'p3' })) })
afterEach(() => { cleanup(); setUsageTransport(undefined); setCredits(undefined); setIpcForTests(undefined) })
async function feed(reports: unknown[]) { answer = { reports }; await act(async () => { await loadUsage({ force: true, refresh: true }) }) }
const show = () => { const { container } = render(<AiButton chatId="c1" open={false} onToggle={() => undefined} />); return container.querySelector<HTMLButtonElement>('.ap-aibtn')! }
const ring = () => screen.queryByTestId('ai-limit')
const at = () => Number(ring()!.style.getPropertyValue('--at'))

describe('the AI limit around its logo', () => {
  it('an AI that reports a limit has the ring, as full as the reading, and the words come first in the tooltip with the model under them', async () => {
    await feed([{ key: 'p3', view: { state: 'ok', canRefresh: true, windows: [win(), win({ id: 'week', label: { kind: 'weekly' }, usedFraction: .18 })] } }])
    const button = show()
    expect(ring()).not.toBeNull()
    expect(at()).toBeCloseTo(42)
    expect(ring()!.dataset.tone).toBe('quiet')
    const [first, second] = button.title.split('\n')
    expect(first).toMatch(/^5-hour limit: 42% used · resets /)
    expect(second).toMatch(/^Model: /)
    expect(button.getAttribute('aria-label')).toMatch(/^Model: /) // its name is unchanged
    expect(tipTarget(button.querySelector('.au-tb__word'))).toBe(button) // the panel's own tooltip, not the system's, though the button has a word
  })

  it('no reading, a model on this computer, or a sign-in that ran out: no ring and the tooltip of before; Acira\'s own credits never stand in for it', async () => {
    setCredits({ used: 3200, limit: 10000, held: 0, left: 6800 })
    for (const reports of [[], [{ key: 'p3', noReport: true }], [{ key: 'p3', noReport: true, local: true }], [{ key: 'p3', view: { state: 'ok', canRefresh: false, windows: [] } }]]) {
      await feed(reports)
      const button = show()
      expect(ring(), JSON.stringify(reports)).toBeNull()
      expect(button.title).toMatch(/^Model: /)
      cleanup()
    }
    await feed([{ key: 'p3', view: { state: 'ok', canRefresh: true, windows: [win()] } }])
    appStore.set(s => ({ ...s, providers: [provider({ subscription: { status: 'expired' } })] }))
    show()
    expect(ring()).toBeNull()
  })

  it('colours at the limits ring\'s points; a reached limit closes the circle; a sliver is still seen', async () => {
    for (const [f, tone, full] of [[.005, 'quiet', 4], [.74, 'quiet', 74], [.75, 'caution', 75], [.9, 'warning', 90], [1, 'limit', 101]] as const) {
      await feed([{ key: 'p3', view: { state: 'ok', canRefresh: true, windows: [win({ usedFraction: f })] } }])
      show()
      expect([ring()!.dataset.tone, Math.round(at())], String(f)).toEqual([tone, full])
      cleanup()
    }
  })

  it('the logo stays the button\'s own child (the box\'s movements look for it there), and the ring takes no room and no press', async () => {
    await feed([{ key: 'p3', view: { state: 'ok', canRefresh: true, windows: [win()] } }])
    const button = show()
    expect(button.querySelector(':scope > .ap-brand')).not.toBeNull()
    expect(ring()!.parentElement).toBe(button)
    const css = readFileSync('src/features/model/modelchip.css', 'utf8')
    expect(css).toMatch(/\.app \.ap-ailimit \{ position: absolute;[^}]*pointer-events: none;/)
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{ \.app \.ap-ailimit, \.app \.ap-ailimit circle, \.app \.ap-aibtn > \.au-tb__word \{ transition: none; \} \}/)
  })
})

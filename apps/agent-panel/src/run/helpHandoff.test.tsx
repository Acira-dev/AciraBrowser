// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// HUM-1 / HUM-2 / HUM-3 / TO-1 in the panel: a sign-in / 2FA / CAPTCHA hand-off shows the person the tab ("Show me", "Take over" bring it to the front),
// counts as waiting on them, says when the page looks done, and Hand back carries the person's note.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { resetSiteInfoCacheForTests } from '../ipc/siteInfo'
import { appStore } from '../state/app'
import { ingestEvents, isWaitingOnUser, resetRunsForTests, runsStore, useBadgeCounts } from '../state/runs'
import { setLocale } from '@browser/i18n'
import { LOCALES } from '@browser/i18n/locales'
import { LiveMeta, sentencesOf, StatusLine } from './StatusLine'
import { statusLineFor } from './labels'
import { ARM_MS } from '../approvals/arming'

/** past the 300 ms in which a card's answers are inert (approvals/arming.ts) */
const arms = () => act(async () => { await new Promise(r => setTimeout(r, ARM_MS + 40)) })

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq })
let invoke: ReturnType<typeof vi.fn>

beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  invoke = vi.fn(async () => ({ ok: true }))
  setIpcForTests({ invoke: invoke as never })
  resetRunsForTests()
  appStore.set((s) => ({ ...s, tabs: [{ tabId: 't1', profileId: 'p1', url: 'https://mail.example/login', title: 'Mail', visible: false }] }))
})
afterEach(() => {
  setIpcForTests(undefined)
  setRegistryForTests(undefined)
})

const base: RunEvent[] = [
  { ...b(1), type: 'run.state', state: 'running' },
  { ...b(2), type: 'tab.claimed', tabId: 't1', profile: HOME, workerId: 'w0', mode: 'owned' },
  { ...b(3), type: 'step', step: { workerId: 'w0', tool: 'navigate', kind: 'navigate', profile: HOME, summary: 'Browsed mail.example', delivery: 'done', origin: 'https://mail.example' } },
]
const help = (reason: 'login' | 'two_factor' | 'captcha' | 'other' | 'card_code', ready?: boolean): RunEvent => ({ ...b(4), type: 'takeover', tabId: 't1', profile: HOME, state: 'requested', reason, ...(ready ? { ready: true } : {}) })

/** The card says what to do as its title and the rest in the line under it (24 Dec 2026: the sign-in card is the box's own card, like every question). */
const says = (title: string | RegExp, line: string | RegExp) => { const card = screen.getByRole('status'); expect(card.querySelector('.ac-title')).toHaveTextContent(title); expect(card.querySelector('.ac-line')).toHaveTextContent(line) }

describe('help request status line', () => {
  it('says what to do, offers Show me / Hand back / Stop, and Show me brings the exact tab to the front', async () => {
    ingestEvents([...base, help('login')])
    render(<StatusLine chatId="c1" onRetry={() => undefined} />)
    says('Please sign in on mail.example, then give it back', 'The agent is paused.')
    expect(screen.getByRole('button', { name: /Show me|Open the page/ })).toHaveAttribute('data-kind', 'main') // one main key: the page; giving it back is the quiet one beside it
    expect(screen.getByRole('button', { name: 'Give back to agent' })).toHaveAttribute('data-kind', 'quiet')
    expect(screen.queryByRole('button', { name: /Take over/ })).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Show me|Open the page/ })) })
    // B6: with the pages feature present the first button is "Open the page" (shell.expand {pages:{action:'open'}}); without it, Show me (tabs.activate)
    expect(invoke.mock.calls.some(c => (c[0] === 'tabs.activate' && (c[1] as { tabId?: string }).tabId === 't1') || (c[0] === 'shell.expand' && (c[1] as { pages?: { action?: string; tabId?: string } }).pages?.tabId === 't1'))).toBe(true)
  })

  it('Hand back from the help state carries the note and the help tab', async () => {
    ingestEvents([...base, help('two_factor')])
    render(<StatusLine chatId="c1" onRetry={() => undefined} />)
    expect(screen.getByRole('status')).toHaveTextContent('enter the code')
    fireEvent.change(screen.getByLabelText('Note for the agent (optional)'), { target: { value: 'I picked the blue one, continue to checkout' } })
    await arms()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Give back to agent' })) }) // RULED 14 Dec 2026 (founder: hand-back buttons say "agent")
    expect(invoke).toHaveBeenCalledWith('takeover.handback', { runId: 'r1', tabId: 't1', note: 'I picked the blue one, continue to checkout' })
  })

  it('says "Looks done" and makes Hand back the primary action once the wall is gone', () => {
    ingestEvents([...base, help('login', true)])
    render(<StatusLine chatId="c1" onRetry={() => undefined} />)
    says('Give it back to the agent?', 'Looks done on mail.example.')
    expect(screen.getByRole('button', { name: 'Give back to agent' })).toHaveAttribute('data-kind', 'main') // RULED 14 Dec 2026 (founder: hand-back buttons say "agent")
  })

  // AUTO1: the block is gone and the page is quiet: the line counts down to an automatic continue; "Not yet" stops it (and goes to main as takeover.hold), Hand back still works
  it('shows the countdown to an automatic continue with a Not yet button, and Not yet is sent as takeover.hold', async () => {
    ingestEvents([...base, { ...b(4), type: 'takeover', tabId: 't1', profile: HOME, state: 'requested', reason: 'captcha', auto: { endsAt: Date.now() + 5000 } } as RunEvent])
    render(<StatusLine chatId="c1" onRetry={() => undefined} />)
    says('Looks done on mail.example', /Continuing in [1-5] seconds?/)
    await arms()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Not yet' })) })
    expect(invoke).toHaveBeenCalledWith('takeover.hold', { runId: 'r1', tabId: 't1' })
    // main answers with a plain takeover event again (no auto): the line is the ordinary help line, with no Not yet
    act(() => { ingestEvents([{ ...b(5), type: 'takeover', tabId: 't1', profile: HOME, state: 'requested', reason: 'captcha' } as RunEvent]) })
    expect(screen.queryByRole('button', { name: 'Not yet' })).toBeNull()
    says('Please finish the check on mail.example, then give it back', 'The agent is paused.')
    await arms() // other keys in the same place: they wait again
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Give back to agent' })) }) // RULED 14 Dec 2026 (founder: hand-back buttons say "agent"; the countdown and its Not yet are unchanged, only this button's name was stale)
    expect(invoke).toHaveBeenCalledWith('takeover.handback', { runId: 'r1', tabId: 't1', note: undefined })
  })

  it('a code hand-over never shows a countdown line (the button is the only way)', () => {
    ingestEvents([...base, help('two_factor')])
    render(<StatusLine chatId="c1" onRetry={() => undefined} />)
    expect(screen.queryByRole('button', { name: 'Not yet' })).toBeNull()
    expect(screen.getByRole('status')).not.toHaveTextContent(/Continuing in/)
  })

  it('copy per reason', () => {
    const run = (reason: 'login' | 'two_factor' | 'captcha' | 'other' | 'card_code') => {
      resetRunsForTests()
      ingestEvents([...base, help(reason)])
      return statusLineFor(runsStore.get().runs.r1, 'shop.example', '0:10').text
    }
    expect(run('captcha')).toContain('finish the check')
    expect(run('other')).toContain('take care of something')
    expect(run('card_code')).toContain('type the security code for your card')
  })

  it.each(LOCALES.map(l => l.code))('%s: the reason is said in the panel\'s own language, with a site and without one, and stays the card\'s title', async (code) => {
    const at = (event: RunEvent[], site?: string) => { resetRunsForTests(); ingestEvents([...base, ...event]); return statusLineFor(runsStore.get().runs.r1, site, '0:10').text }
    const reasons = ['login', 'two_factor', 'captcha', 'other', 'card_code'] as const
    await setLocale(code)
    try {
      const titles = [undefined, 'shop.example'].flatMap(site => reasons.map((reason) => {
        const said = sentencesOf(at([help(reason)], site))
        expect(said, said.join(' | ')).toHaveLength(2) // "The agent is paused." is the line, what to do is the title
        if (site) expect(said[1]).toContain(site)
        return said[1]
      }))
      expect(new Set(titles).size).toBe(10) // a sentence of its own for each reason, with the site and with "the page"
      const more = [at([help('login', true)]), at([{ ...help('captcha'), auto: { endsAt: Date.now() + 5000 } } as RunEvent]), at([{ ...b(5), type: 'run.state', state: 'user_control' }]), at([]), at([{ ...b(5), type: 'run.state', state: 'stopping' }])]
      if (code !== 'en') for (const text of [...titles, ...more]) expect(text.replace('shop.example', '')).not.toMatch(/\b(the|sign|enter|finish|check|type|security|your|card|take|care|Working|Stopping)\b/i)
      for (const text of [...titles, ...more]) expect(text).not.toMatch(/[{}]|undefined/)
    } finally { await setLocale('en') }
  })
})

describe('waiting on the person', () => {
  it('a help request counts as waiting (badges, needs-you list); a hand back clears it', () => {
    ingestEvents(base)
    expect(isWaitingOnUser(runsStore.get().runs.r1!)).toBe(false)
    ingestEvents([help('captcha')])
    expect(isWaitingOnUser(runsStore.get().runs.r1!)).toBe(true)
    ingestEvents([{ ...b(5), type: 'takeover', tabId: 't1', profile: HOME, state: 'handed_back', reason: 'captcha' }])
    expect(isWaitingOnUser(runsStore.get().runs.r1!)).toBe(false)
  })

  it('useBadgeCounts counts it as "needs you"', () => {
    ingestEvents([...base, help('login')])
    let counts: ReturnType<typeof useBadgeCounts> | undefined
    function Probe() {
      counts = useBadgeCounts()
      return null
    }
    render(<Probe />)
    expect(counts?.needsYou).toBe(1)
  })
})

describe('recording indicator (RP-2)', () => {
  it('shows "Recording" while a task runs and recording is on, "Not recording this site" on a bank, nothing when it is off', async () => {
    // S2: main answers whether a site is recorded (rules.explain; one sensitive-site source in core)
    resetSiteInfoCacheForTests()
    invoke.mockImplementation(async (name: string, p?: { origin?: string }) => (name === 'rules.explain' ? { ok: true, rows: [], recording: { skipped: /chase\.com/.test(p?.origin ?? '') } } : { ok: true }))
    ingestEvents(base)
    appStore.set(s => ({ ...s, settings: { ...s.settings, recordingEnabled: true } }))
    const { unmount } = render(<LiveMeta run={runsStore.get().runs.r1!} />)
    expect(screen.getByTestId('recording-tag')).toHaveTextContent('Recording')
    unmount()
    resetRunsForTests()
    ingestEvents([base[0]!, base[1]!, { ...b(3), type: 'step', step: { workerId: 'w0', tool: 'navigate', kind: 'navigate', profile: HOME, summary: 'Browsed', delivery: 'done', origin: 'https://secure.chase.com' } }])
    const second = render(<LiveMeta run={runsStore.get().runs.r1!} />)
    expect(await screen.findByText('Not recording this site')).toBeInTheDocument()
    // SRV1 (item 3): the status line asks for the recording mode only (main answers it on the device: no question to Acira's guard)
    expect(invoke).toHaveBeenCalledWith('rules.explain', { origin: 'https://secure.chase.com', only: 'recording' })
    second.unmount()
    resetRunsForTests()
    ingestEvents(base)
    appStore.set(s => ({ ...s, settings: { ...s.settings, recordingEnabled: false } }))
    render(<LiveMeta run={runsStore.get().runs.r1!} />)
    expect(screen.queryByTestId('recording-tag')).toBeNull()
  })
})

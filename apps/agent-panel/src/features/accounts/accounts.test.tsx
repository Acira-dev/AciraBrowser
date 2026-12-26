// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Consent card on mock IPC (CP1), badge, Account access list.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Grant, GrantRequest, ProfileRef, RunEvent } from '@contracts'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { ingestEvents, resetRunsForTests } from '../../state/runs'
import { ConsentCard } from './ConsentCard'
import { ConsentEvent } from './ConsentEvent'
import { GrantsList } from './GrantsList'
import { ProfileBadge } from './ProfileBadge'
import { feature } from './index'
import type { GrantList } from './model'

const home: ProfileRef = { profileId: 'p-a', label: 'A', name: 'Personal', home: true, emailMasked: 'tes...@gmail.com', color: '#4285f4' }
const work: ProfileRef = { profileId: 'p-b', label: 'B', name: 'Work', home: false, emailMasked: 'ran...@gmail.com', color: '#0f9d58' }
const request = (o: Partial<GrantRequest> = {}): GrantRequest => ({
  requestId: 'grq-1', runId: 'r1', target: work, sites: ['https://mail.google.com', 'https://accounts.google.com'], ops: ['read'], flows: [], inUserRequest: true, source: 'agent', ...o,
})
const grant = (o: Partial<Grant> = {}): Grant => ({
  id: 'g1', revision: 1, createdAt: 0, expiresAt: Date.now() + 3_600_000, scope: 'task', runId: 'r1', home, target: work, sites: ['https://mail.google.com'], ops: ['read', 'interact', 'commit'], flows: [], maxTabs: 3, createdVia: 'consent_card', digest: 'd', ...o,
})

let invoke: ReturnType<typeof vi.fn>
let onEvent: (cb: (e: any) => void) => () => void
beforeEach(() => {
  vi.useFakeTimers()
  invoke = vi.fn(async () => ({ ok: true, decision: 'allowed' }))
  onEvent = () => () => undefined
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: cb => onEvent(cb), onShell: () => () => undefined })
})
afterEach(() => { vi.useRealTimers(); setIpcForTests(undefined) })

const arm = () => act(() => { vi.advanceTimersByTime(350) })
const card = (p: Partial<React.ComponentProps<typeof ConsentCard>> = {}) =>
  render(<ConsentCard request={request()} home={home} homeEmail="test123@gmail.com" targetEmail="randomdude@gmail.com" provider={{ kind: 'anthropic', model: 'Claude Sonnet' }} {...p} />)

describe('ConsentCard (21 section 2.3 copy)', () => {
  it('renders the card with accounts, sites, allowed ops, data line, expiry and the promise', () => {
    card()
    expect(screen.getByRole('alertdialog', { name: 'Use another account for this task?' })).toBeInTheDocument()
    expect(screen.getByText(/Acira, working for/)).toBeInTheDocument()
    expect(screen.getByText('test123@gmail.com')).toBeInTheDocument()
    expect(screen.getByText('randomdude@gmail.com')).toBeInTheDocument()
    expect(screen.getByTestId('consent-sites').textContent).toBe('mail.google.com, accounts.google.com')
    expect(screen.getByLabelText('Read pages')).toBeChecked()
    expect(screen.getByLabelText('Read pages')).toBeDisabled()
    expect(screen.getByLabelText(/Click and type/)).not.toBeChecked()
    expect(screen.getByLabelText(/Use saved password/)).not.toBeChecked()
    expect(screen.getByText('Page text from Work will be sent to Anthropic (Claude Sonnet).')).toBeInTheDocument()
    expect(screen.getByLabelText('Allow copying data from Work to Personal')).not.toBeChecked()
    expect(screen.getByLabelText('Allow copying data from Personal to Work')).not.toBeChecked()
    expect(screen.getByRole('button', { name: /^When access ends:/ })).toHaveAttribute('data-value', 'task') // a menu button, not a <select> (90 §7)
    expect(screen.getByText(/Acira never gives either account’s cookies or passwords to the AI/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Block' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Allow for this task' })).toHaveAttribute('data-kind', 'main')
  })

  it('model proposed ops pre-tick the boxes; masked emails are used when the trusted view is not there yet', () => {
    card({ request: request({ ops: ['read', 'interact', 'commit', 'login_fill'] }), homeEmail: undefined, targetEmail: undefined })
    expect(screen.getByLabelText(/Click and type/)).toBeChecked()
    expect(screen.getByLabelText(/Use saved password/)).toBeChecked()
    expect(screen.getByText('ran...@gmail.com')).toBeInTheDocument()
    expect(screen.queryByText('randomdude@gmail.com')).not.toBeInTheDocument()
  })

  it('no "Not in your request" banner when the user asked; focus lands on the card', () => {
    card()
    expect(screen.queryByText('Not in your request')).not.toBeInTheDocument()
    expect(screen.getByRole('alertdialog')).toHaveFocus()
  })

  it('model-raised and not in the request: red banner and default focus on Don’t allow', () => {
    card({ request: request({ inUserRequest: false }) })
    const banner = screen.getByRole('alert')
    expect(banner).toHaveTextContent('Not in your request')
    expect(banner).toHaveClass('ac-warn') // DI-1: the caution box of the browser's card, not a red slab
    expect(screen.getByRole('button', { name: 'Block' })).toHaveFocus()
  })

  it('buttons are inert for 300 ms so a stray Enter or click cannot answer', async () => {
    card()
    fireEvent.click(screen.getByRole('button', { name: 'Allow for this task' }))
    expect(invoke).not.toHaveBeenCalled()
    arm()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow for this task' })) })
    expect(invoke).toHaveBeenCalledTimes(1)
  })

  it('Esc never answers', () => {
    card()
    arm()
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(invoke).not.toHaveBeenCalled()
  })

  it('Allow sends the edits: sites, ops, flows, expiry; then collapses to a record only after main says ok', async () => {
    let resolve!: (v: unknown) => void
    invoke.mockImplementationOnce(() => new Promise(r => { resolve = r }))
    card()
    arm()
    fireEvent.click(screen.getByLabelText(/Click and type/))
    fireEvent.click(screen.getByLabelText('Allow copying data from Work to Personal'))
    fireEvent.click(screen.getByRole('button', { name: /^When access ends:/ }))
    fireEvent.click(screen.getByRole('option', { name: '24 hours' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Sites Acira may use in the other account'), { target: { value: 'mail.google.com, calendar.google.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.getByRole('button', { name: 'Allow for 24 hours' })).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow for 24 hours' })) })
    expect(invoke).toHaveBeenCalledWith('grants.answer', {
      requestId: 'grq-1',
      allow: true,
      edits: { sites: ['mail.google.com', 'calendar.google.com'], ops: ['read', 'interact', 'commit'], flowTargetToHome: true, flowHomeToTarget: false, expiry: '24h' },
    })
    // nothing claims "Allowed" before main answered
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Allow for 24 hours' })).toBeDisabled()
    await act(async () => { resolve({ ok: true, decision: 'allowed' }) })
    expect(screen.getByRole('status')).toHaveTextContent('Allowed')
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('names the two accounts in words, never as avatars (98 D48): "Personal → Work", no disc on the title or the card', () => {
    const { container } = card()
    expect(screen.getByTestId('consent-path')).toHaveTextContent('Personal → Work')
    expect(container.querySelector('.ap-avatar')).toBeNull()
    expect(container.querySelector('h3')).toHaveTextContent('Use your Work account on mail.google.com, accounts.google.com?')
    // without the home account there is no "from" to name
    card({ home: undefined })
    expect(screen.getAllByTestId('consent-path')).toHaveLength(1)
  })

  it('Don’t allow sends no edits and records "Not allowed"', async () => {
    invoke.mockResolvedValueOnce({ ok: true, decision: 'denied' })
    card()
    arm()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Block' })) })
    expect(invoke).toHaveBeenCalledWith('grants.answer', { requestId: 'grq-1', allow: false })
    expect(screen.getByText('Not allowed')).toBeInTheDocument()
  })

  it('a refused answer shows the reason, keeps the card and re-enables the buttons', async () => {
    invoke.mockResolvedValueOnce({ ok: false, code: 'invalid_edits', message: 'One of the sites is not valid.' })
    card()
    arm()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow for this task' })) })
    expect(screen.getByRole('alert')).toHaveTextContent('One of the sites is not valid.')
    expect(screen.getByRole('button', { name: 'Allow for this task' })).toBeEnabled()
    invoke.mockResolvedValueOnce({ ok: false, code: 'already_answered', message: 'x' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow for this task' })) })
    expect(screen.getByRole('alert')).toHaveTextContent('This request is no longer waiting.')
  })

  it('an IPC failure is shown, not swallowed', async () => {
    invoke.mockRejectedValueOnce(new Error('The agent is not available in this window.'))
    card()
    arm()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow for this task' })) })
    expect(screen.getByRole('alert')).toHaveTextContent('The agent is not available in this window.')
  })

  it('Allow is disabled with no sites', () => {
    card()
    arm()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Sites Acira may use in the other account'), { target: { value: '  ' } })
    expect(screen.getByRole('button', { name: 'Allow for this task' })).toBeDisabled()
  })

  it.each([
    ['allowed', 'Allowed'],
    ['denied', 'Not allowed'],
    ['closed', 'Closed without an answer'],
  ] as const)('answered cards collapse to a record: %s', (status, text) => {
    card({ status })
    expect(screen.getByRole('status')).toHaveTextContent(`Account access:`)
    expect(screen.getByRole('status')).toHaveTextContent(text)
    expect(screen.getByRole('status')).toHaveTextContent('Work')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('page-derived text is never rendered as markup: site and name strings are escaped text', () => {
    card({ request: request({ sites: ['https://x.test/<img src=x onerror=alert(1)>'] }), home: { ...home, name: '<b>Personal</b>' } })
    expect(document.querySelector('img')).toBeNull()
    expect(document.querySelector('b')).toBeNull()
  })
})

describe('ProfileBadge', () => {
  it('colour dot + initial + name, masked email on the title', () => {
    const { container } = render(<ProfileBadge profile={work} />)
    const dot = container.querySelector('.ap-badge__dot') as HTMLElement
    expect(dot).toHaveTextContent('W')
    expect(dot.style.background).not.toBe('')
    expect(screen.getByLabelText('Account: Work (ran...@gmail.com)')).toBeInTheDocument()
    expect(container.querySelector('[data-label="B"]')).not.toBeNull()
  })
  it('md shows the masked email, never a full one', () => {
    render(<ProfileBadge profile={work} size="md" />)
    expect(screen.getByText('ran...@gmail.com')).toBeInTheDocument()
  })
  it('home accounts are marked', () => {
    const { container } = render(<ProfileBadge profile={home} />)
    expect(container.querySelector('[data-home]')).not.toBeNull()
  })
  it('is registered in the feature slots', () => {
    expect(feature.ProfileBadge).toBe(ProfileBadge)
    expect(feature.eventRenderers?.['grant.requested']).toBeDefined()
    expect(Array.isArray(feature.settings) ? feature.settings[0]?.id : (feature.settings as { id: string }).id).toBe('accounts')
  })
})

describe('GrantsList (Settings > Account access)', () => {
  const listed = (over: Partial<GrantList> = {}): GrantList => ({
    pending: [],
    grants: [
      { grant: grant({ id: 'g-active' }), state: 'active' },
      { grant: grant({ id: 'g-old', revokedAt: 5 }), state: 'revoked' },
      { grant: grant({ id: 'g-exp', expiresAt: 1 }), state: 'expired' },
    ],
    ...over,
  })

  it('lists active grants with Revoke and past ones collapsed without it', async () => {
    invoke.mockImplementation(async (name: string) => (name === 'grants.list' ? listed() : { ok: true }))
    await act(async () => { render(<GrantsList />) })
    const active = document.querySelector('[data-grant="g-active"]') as HTMLElement
    expect(within(active).getByRole('button', { name: 'Revoke access to Work' })).toBeInTheDocument()
    expect(active).toHaveTextContent('mail.google.com')
    expect(active).toHaveTextContent('Until this task ends')
    const past = document.querySelectorAll('details [data-grant]')
    expect(past).toHaveLength(2)
    expect(within(past[0] as HTMLElement).queryByRole('button')).toBeNull()
    expect(screen.getByText('Past access (2)')).toBeInTheDocument()
  })

  it('Revoke calls grants.revoke and reloads', async () => {
    let revoked = false
    invoke.mockImplementation(async (name: string) => {
      if (name === 'grants.revoke') { revoked = true; return { ok: true } }
      return revoked ? { pending: [], grants: [{ grant: grant({ id: 'g-active', revokedAt: 9 }), state: 'revoked' }] } : listed({ grants: [{ grant: grant({ id: 'g-active' }), state: 'active' }] })
    })
    await act(async () => { render(<GrantsList />) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Revoke access to Work' })) })
    expect(invoke).toHaveBeenCalledWith('grants.revoke', { grantId: 'g-active' })
    expect(screen.getByText('No other account is in use.')).toBeInTheDocument()
  })

  it('reloads when a grant changes while the sheet is open', async () => {
    let handler!: (e: unknown) => void
    onEvent = cb => { handler = cb; return () => undefined }
    invoke.mockResolvedValue({ pending: [], grants: [] })
    await act(async () => { render(<GrantsList />) })
    const before = invoke.mock.calls.filter(c => c[0] === 'grants.list').length
    await act(async () => { handler({ type: 'grant.changed', change: 'revoked' }) })
    await act(async () => { handler({ type: 'step' }) })
    expect(invoke.mock.calls.filter(c => c[0] === 'grants.list').length).toBe(before + 1)
  })

  it('says so when it cannot load, and when requests wait', async () => {
    invoke.mockRejectedValueOnce(new Error('x'))
    await act(async () => { render(<GrantsList />) })
    expect(screen.getByRole('alert')).toHaveTextContent('Account access could not be loaded.')
  })

  it('shows how many requests wait in chats', async () => {
    invoke.mockResolvedValue(listed({ pending: [{ request: request(), home, createdAt: 1 }, { request: request({ requestId: 'grq-2' }), home, createdAt: 2 }] }))
    await act(async () => { render(<GrantsList />) })
    expect(screen.getByTestId('grants-waiting')).toHaveTextContent('2 requests are waiting for your answer in chats.')
  })
})

describe('ConsentEvent (registry renderer on the run store)', () => {
  const requested = (): Extract<RunEvent, { type: 'grant.requested' }> => ({ type: 'grant.requested', runId: 'r1', chatId: 'c1', seq: 3, at: 1, request: request() })

  it('pending: full card with the trusted emails from grants.list; then the record once the grant is created', async () => {
    resetRunsForTests()
    invoke.mockImplementation(async (name: string) => (name === 'grants.list' ? { pending: [{ request: request(), home, homeEmail: 'test123@gmail.com', targetEmail: 'randomdude@gmail.com', createdAt: 1 }], grants: [] } : { ok: true }))
    act(() => ingestEvents([{ type: 'run.state', runId: 'r1', chatId: 'c1', seq: 1, at: 1, state: 'running' }, requested()]))
    await act(async () => { render(<ConsentEvent event={requested()} chatId="c1" runId="r1" pinned runState="running" />) })
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(screen.getByText('randomdude@gmail.com')).toBeInTheDocument()
    expect(screen.getByText('test123@gmail.com')).toBeInTheDocument()
    act(() => ingestEvents([{ type: 'grant.changed', runId: 'r1', chatId: 'c1', seq: 4, at: 2, grant: grant(), change: 'created' }]))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Allowed')
  })

  it('a denied card (closing notice) is a record that says so', async () => {
    resetRunsForTests()
    invoke.mockResolvedValue({ pending: [], grants: [] })
    act(() => ingestEvents([{ type: 'run.state', runId: 'r1', chatId: 'c1', seq: 1, at: 1, state: 'running' }, requested(), { type: 'notice', runId: 'r1', chatId: 'c1', seq: 4, at: 2, level: 'info', tpl: 'profile.request_closed', values: { requestId: 'grq-1', outcome: 'denied' } }]))
    await act(async () => { render(<ConsentEvent event={requested()} chatId="c1" runId="r1" runState="running" />) })
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })
})

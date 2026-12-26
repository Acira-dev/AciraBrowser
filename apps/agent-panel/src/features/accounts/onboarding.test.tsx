// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Account onboarding card, Settings > Account access (profiles + their own rules, add an account, standing access,
// the shared-profile chip) on a scripted IPC.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GrantRequest, ProfileRef, RunEvent } from '@contracts'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { setLocale } from '@browser/i18n'
import { ingestEvents, resetRunsForTests } from '../../state/runs'
import { AccountsSettings } from './AccountsSettings'
import { AddAccountCard } from './AddAccountCard'
import { ConsentEvent } from './ConsentEvent'
import { NEW_ACCOUNT_PREFIX, addAccountState, answerProblem, listing, type AddAccountOffer, type GrantList } from './model'

const home: ProfileRef = { profileId: 'p-a', label: 'A', name: 'Personal', home: true, emailMasked: 'tes...@gmail.com', color: '#4285f4' }
const offer: AddAccountOffer = { email: 'randomdude@gmail.com', suggestedName: 'Randomdude', signInHost: 'accounts.google.com', candidates: [] }
const addRequest = (o: Partial<GrantRequest> = {}): GrantRequest => ({
  requestId: 'grq-add', runId: 'r1', target: { profileId: NEW_ACCOUNT_PREFIX + 'grq-add', label: '?', name: 'ran...@gmail.com', emailMasked: 'ran...@gmail.com', home: false },
  sites: ['https://mail.google.com'], ops: ['read'], flows: [], inUserRequest: true, source: 'proposal', ...o,
})
const notice = (seq: number, tpl: string, values: Record<string, string>): RunEvent => ({ type: 'notice', runId: 'r1', chatId: 'c1', seq, at: seq, level: 'info', tpl, values })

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

describe('model helpers', () => {
  it('addAccountState follows the notices of THIS request', () => {
    const r = addRequest()
    expect(addAccountState(r, true, [])).toBe('pending')
    expect(addAccountState(r, true, [notice(2, 'profile.add_account_step', { requestId: 'grq-add', step: 'creating' })])).toBe('creating')
    expect(addAccountState(r, true, [notice(2, 'profile.add_account_step', { requestId: 'grq-add', step: 'creating' }), notice(3, 'profile.add_account_step', { requestId: 'grq-add', step: 'sign_in' })])).toBe('sign_in')
    expect(addAccountState(r, true, [notice(2, 'profile.add_account_step', { requestId: 'grq-other', step: 'sign_in' })])).toBe('pending')
    expect(addAccountState(r, false, [notice(2, 'profile.request_closed', { requestId: 'grq-add', outcome: 'added' })])).toBe('added')
    expect(addAccountState(r, false, [notice(2, 'profile.request_closed', { requestId: 'grq-add', outcome: 'existing' })])).toBe('added')
    expect(addAccountState(r, false, [notice(2, 'profile.request_closed', { requestId: 'grq-add', outcome: 'denied' })])).toBe('denied')
    expect(addAccountState(r, false, [notice(2, 'profile.add_account_failed', { requestId: 'grq-add', reason: 'x' })])).toBe('failed')
    expect(addAccountState(r, false, [])).toBe('closed')
  })
  it('answerProblem and listing', () => {
    expect(answerProblem({ ok: true, decision: 'allowed' })).toBeUndefined()
    expect(answerProblem(undefined)).toBeUndefined()
    expect(answerProblem({ ok: false, code: 'exists', message: 'x' })).toBe('A profile for this account already exists.')
    expect(answerProblem({ ok: false, code: 'invalid_account', message: 'x' })).toBe('Enter the email of the account.')
    expect(answerProblem({ ok: false, code: 'invalid_edits', message: 'One of the sites is not valid.' })).toBe('One of the sites is not valid.')
    expect(listing(undefined)).toEqual({ pending: [], grants: [], profiles: [], multiAccount: [] })
    expect(listing({ pending: [], grants: [] }).profiles).toEqual([])
  })
})

describe('AddAccountCard', () => {
  const card = (o: Partial<React.ComponentProps<typeof AddAccountCard>> = {}) => render(<AddAccountCard request={addRequest()} offer={offer} home={home} {...o} />)

  it('says which account was named and what will happen; the password stays with the user', () => {
    card()
    expect(screen.getByRole('alertdialog', { name: 'Add this account?' })).toBeInTheDocument()
    expect(screen.getByTestId('offer-email')).toHaveTextContent('randomdude@gmail.com')
    expect(screen.getByText(/You sign in yourself\. Acira never sees the password\./)).toBeInTheDocument() // GRT-7: two short lines
    expect(screen.getByTestId('offer-host')).toHaveTextContent('accounts.google.com')
    expect(screen.getByLabelText('Name of the new account')).toHaveValue('Randomdude')
    expect(screen.getByRole('button', { name: 'Add account and sign in' })).toHaveAttribute('data-kind', 'main')
    expect(screen.getByRole('alertdialog')).toHaveFocus()
    expect(screen.queryByRole('button', { name: /^Create a new account or use an existing one/ })).not.toBeInTheDocument()
  })

  it('buttons are inert for 300 ms; Esc never answers', async () => {
    card()
    fireEvent.click(screen.getByRole('button', { name: 'Add account and sign in' }))
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' })
    expect(invoke).not.toHaveBeenCalled()
    arm()
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' })
    expect(invoke).not.toHaveBeenCalled()
  })

  it('Add sends the chosen name over the trusted channel and shows progress, not success, until main reports', async () => {
    card()
    arm()
    fireEvent.change(screen.getByLabelText('Name of the new account'), { target: { value: 'Work' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add account and sign in' })) })
    expect(invoke).toHaveBeenCalledWith('grants.answer', { requestId: 'grq-add', allow: true, edits: { profileName: 'Work' } })
    expect(screen.getByRole('status')).toHaveTextContent('Creating the account...')
    expect(screen.queryByText('Profile added')).not.toBeInTheDocument()
  })

  it('shows the sign-in step from main, with the Hand back instruction', () => {
    card({ state: 'sign_in' })
    expect(screen.getByRole('status')).toHaveTextContent('Sign in in the new tab, then press Give back.')
    expect(screen.getByRole('status')).toHaveTextContent('Acira never sees the password.')
  })

  it('an existing profile can be picked instead: the answer names it, no new profile', async () => {
    card({ offer: { ...offer, candidates: [{ profileId: 'p-w', name: 'Work', emailMasked: undefined }, { profileId: 'p-x', name: 'Other', emailMasked: 'oth...@x.io' }] } })
    arm()
    fireEvent.click(screen.getByRole('button', { name: /^Create a new account or use an existing one/ }))
    fireEvent.click(screen.getByRole('option', { name: /Use Other/ }))
    expect(screen.queryByLabelText('Name of the new account')).not.toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Use this account' })) })
    expect(invoke).toHaveBeenCalledWith('grants.answer', { requestId: 'grq-add', allow: true, edits: { useProfileId: 'p-x' } })
  })

  it('Don’t add sends no edits; a refusal is shown and the card stays', async () => {
    card()
    arm()
    invoke.mockResolvedValueOnce({ ok: false, code: 'unavailable', message: 'Adding a profile is not available in this build.' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add account and sign in' })) })
    expect(screen.getByRole('alert')).toHaveTextContent('Adding a profile is not available in this build.')
    expect(screen.getByRole('button', { name: 'Add account and sign in' })).toBeEnabled()
    invoke.mockResolvedValueOnce({ ok: true, decision: 'denied' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Block' })) })
    expect(invoke).toHaveBeenLastCalledWith('grants.answer', { requestId: 'grq-add', allow: false })
    expect(screen.getByRole('status')).toHaveTextContent('Not added')
  })

  it.each([['added', 'Account added'], ['denied', 'Not added'], ['failed', 'The account could not be added'], ['closed', 'Closed without an answer']] as const)('record: %s', (state, text) => {
    card({ state })
    expect(screen.getByRole('status')).toHaveTextContent(text)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})

describe('ConsentEvent routes the add-account request', () => {
  const requested = (): Extract<RunEvent, { type: 'grant.requested' }> => ({ type: 'grant.requested', runId: 'r1', chatId: 'c1', seq: 3, at: 1, request: addRequest() })

  it('pending: the add-account card with the email from the trusted listing; after the notices, the progress and the record', async () => {
    resetRunsForTests()
    invoke.mockImplementation(async (name: string) => (name === 'grants.list' ? { pending: [{ request: addRequest(), home, addAccount: offer, createdAt: 1 }], grants: [] } : { ok: true }))
    act(() => ingestEvents([{ type: 'run.state', runId: 'r1', chatId: 'c1', seq: 1, at: 1, state: 'running' }, requested()]))
    await act(async () => { render(<ConsentEvent event={requested()} chatId="c1" runId="r1" pinned runState="running" />) })
    expect(screen.getByRole('alertdialog', { name: 'Add this account?' })).toBeInTheDocument()
    expect(screen.getByTestId('offer-email')).toHaveTextContent('randomdude@gmail.com')
    act(() => ingestEvents([notice(4, 'profile.add_account_step', { requestId: 'grq-add', step: 'sign_in' })]))
    expect(screen.getByRole('status')).toHaveTextContent('Sign in in the new tab, then press Give back.')
    act(() => ingestEvents([notice(5, 'profile.request_closed', { requestId: 'grq-add', outcome: 'added' })]))
    expect(screen.getByRole('status')).toHaveTextContent('Account added')
  })

  it('nothing actionable before the offer arrives (no card with a blank email)', async () => {
    resetRunsForTests()
    invoke.mockResolvedValue({ pending: [], grants: [] })
    act(() => ingestEvents([{ type: 'run.state', runId: 'r1', chatId: 'c1', seq: 1, at: 1, state: 'running' }, requested()]))
    const { container } = render(<ConsentEvent event={requested()} chatId="c1" runId="r1" pinned runState="running" />)
    await act(async () => { await Promise.resolve() })
    expect(container).toBeEmptyDOMElement()
  })
})

describe('Settings > Account access', () => {
  const grantsList = (over: Partial<GrantList> = {}): GrantList => ({
    pending: [],
    grants: [],
    profiles: [
      { profileId: 'p-a', name: 'Personal', email: 'test123@gmail.com', emailMasked: 'tes...@gmail.com', color: '#4285f4', isActive: true },
      { profileId: 'p-b', name: 'Work', email: 'randomdude@gmail.com', emailMasked: 'ran...@gmail.com', color: '#0f9d58', isActive: false },
    ],
    multiAccount: [],
    ...over,
  })
  const rule = (o: Record<string, unknown>) => ({ id: 'r-1', revision: 1, layer: 'user', scope: 'website', origin: 'https://mail.google.com', actionClass: 'send_message', decision: 'block', locked: false, source: 'user', createdAt: 1, ...o })
  const script = (list: GrantList, rules: unknown[] = []) =>
    invoke.mockImplementation(async (name: string) => (name === 'grants.list' ? list : name === 'rules.list' ? { rules, defaults: [] } : { ok: true, decision: 'allowed' }))

  it('lists the profiles with full emails and which one is open now', async () => {
    script(grantsList())
    await act(async () => { render(<AccountsSettings />) })
    const personal = document.querySelector('[data-profile="p-a"]') as HTMLElement
    expect(personal).toHaveTextContent('Personal')
    expect(personal).toHaveTextContent('test123@gmail.com')
    expect(personal).toHaveTextContent('Open now')
    expect(document.querySelector('[data-profile="p-b"]')).toHaveTextContent('randomdude@gmail.com')
  })

  it('per-account rules: only this profile’s own rules are shown; switching Allow/Ask/Block and removing go through rules.*', async () => {
    script(grantsList(), [rule({ id: 'r-b', profileId: 'p-b' }), rule({ id: 'r-a', profileId: 'p-a', actionClass: 'delete', origin: 'https://other.test' }), rule({ id: 'r-g', actionClass: 'purchase' }), rule({ id: 'r-task', layer: 'task', profileId: 'p-b' })])
    await act(async () => { render(<AccountsSettings />) })
    const work = document.querySelector('li[data-profile="p-b"]') as HTMLElement
    await act(async () => { fireEvent.click(within(work).getByRole('button', { name: 'Rules for Work' })) })
    expect(within(work).getByText(/Send a message on mail.google.com/)).toBeInTheDocument()
    expect(work.querySelectorAll('[data-rule]')).toHaveLength(1) // not the Personal rule, not the global one, not the task rule
    expect(within(work).getByText(/A Block here wins over an Allow/)).toBeInTheDocument()
    await act(async () => { fireEvent.click(within(work).getByRole('button', { name: 'Ask' })) })
    expect(invoke).toHaveBeenCalledWith('rules.upsert', { id: 'r-b', scope: 'website', origin: 'https://mail.google.com', element: undefined, actionClass: 'send_message', decision: 'ask', profileId: 'p-b' })
    await act(async () => { fireEvent.click(within(work).getByRole('button', { name: /Remove rule: Send a message/ })) })
    expect(invoke).toHaveBeenCalledWith('rules.delete', { id: 'r-b' })
  })

  it('adds a rule for this account: website, kind, decision, profileId; a locked refusal is shown in plain words', async () => {
    script(grantsList())
    await act(async () => { render(<AccountsSettings />) })
    const work = document.querySelector('li[data-profile="p-b"]') as HTMLElement
    await act(async () => { fireEvent.click(within(work).getByRole('button', { name: 'Rules for Work' })) })
    expect(within(work).getByTestId('prules-empty')).toBeInTheDocument()
    fireEvent.change(within(work).getByLabelText('Site for a new rule in Work'), { target: { value: 'mail.google.com' } })
    fireEvent.change(within(work).getByLabelText('Kind of action'), { target: { value: 'delete' } })
    fireEvent.change(within(work).getByLabelText('What happens'), { target: { value: 'block' } })
    await act(async () => { fireEvent.click(within(work).getByRole('button', { name: 'Add rule' })) })
    expect(invoke).toHaveBeenCalledWith('rules.upsert', { scope: 'website', origin: 'mail.google.com', actionClass: 'delete', decision: 'block', profileId: 'p-b' })
    invoke.mockImplementation(async (name: string) => { if (name === 'rules.upsert') throw new Error('LOCKED_CLASS: That kind of action cannot be allowed.'); return name === 'rules.list' ? { rules: [] } : grantsList() })
    fireEvent.change(within(work).getByLabelText('Site for a new rule in Work'), { target: { value: 'x.test' } })
    await act(async () => { fireEvent.click(within(work).getByRole('button', { name: 'Add rule' })) })
    expect(within(work).getByRole('alert')).toHaveTextContent('That kind of action cannot be allowed.')
  })

  it('Add an account: sends the email and name over grants.answer; shows the refusal for an existing account', async () => {
    script(grantsList())
    await act(async () => { render(<AccountsSettings />) })
    fireEvent.change(screen.getByLabelText('Email of the account'), { target: { value: 'new@example.test' } })
    fireEvent.change(screen.getByLabelText('Name of the profile (optional)'), { target: { value: 'Side' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add and sign in' })) })
    expect(invoke).toHaveBeenCalledWith('grants.answer', { requestId: 'add-account', allow: true, edits: { addAccount: { email: 'new@example.test', name: 'Side' } } })
    expect(screen.getByTestId('add-account-form')).toHaveTextContent('Profile added. Sign in in the new tab.')
    invoke.mockImplementation(async (name: string) => (name === 'grants.list' ? grantsList() : { ok: false, code: 'exists', message: 'x' }))
    fireEvent.change(screen.getByLabelText('Email of the account'), { target: { value: 'randomdude@gmail.com' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add and sign in' })) })
    expect(within(screen.getByTestId('add-account-form')).getByRole('alert')).toHaveTextContent('A profile for this account already exists.')
  })

  it('Standing access: needs two profiles, sites and an end; sends ops, flows and expiry; never offers "forever"', async () => {
    script(grantsList())
    await act(async () => { render(<AccountsSettings />) })
    const form = screen.getByTestId('standing-form')
    expect(within(form).getByRole('button', { name: /Allow for 1 hour/ })).toBeDisabled() // no sites yet
    expect([...within(form).getAllByRole('option')].map(o => o.textContent)).not.toContain('Forever')
    fireEvent.change(within(form).getByLabelText('Sites for standing access'), { target: { value: 'mail.google.com, accounts.google.com' } })
    fireEvent.click(within(form).getByLabelText(/Click and type/))
    fireEvent.click(within(form).getByLabelText('Allow copying data from Work to Personal'))
    fireEvent.change(within(form).getByDisplayValue('1 hour'), { target: { value: '24h' } })
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Allow for 24 hours' })) })
    expect(invoke).toHaveBeenCalledWith('grants.answer', {
      requestId: 'standing-grant',
      allow: true,
      edits: { standing: { homeProfileId: 'p-a', targetProfileId: 'p-b', sites: ['mail.google.com', 'accounts.google.com'], ops: ['read', 'interact', 'commit'], flowTargetToHome: true, flowHomeToTarget: false, expiry: '24h' } },
    })
    expect(form).toHaveTextContent('Allowed for 24 hours. You can revoke it below.')
  })

  it.each([
    ['de', 'Für 24 Stunden erlauben', 'Erlaubt für 24 Stunden.'], ['fr', 'Autoriser pendant 24 heures', 'Autorisé pour 24 heures.'], ['ru', 'Разрешить на 24 часа', 'Разрешено на 24 часа.'], ['ja', '24 時間許可', '24 時間許可しました。'],
  ])('Standing access says how long in the person\'s language, the same on the button and in the line after it: %s (Beta 15: it said "for 24 hours" in English everywhere)', async (locale, button, line) => {
    const plain = (s: string | null) => (s ?? '').replace(/[\u00a0\u202f]/g, ' ') // a number keeps its unit on its line (French)
    await setLocale(locale as 'de')
    try {
      script(grantsList())
      await act(async () => { render(<AccountsSettings />) })
      const form = screen.getByTestId('standing-form')
      fireEvent.change(form.querySelectorAll('input.ac-quote')[0]!, { target: { value: 'mail.google.com' } })
      fireEvent.change(within(form).getByDisplayValue(/^1 /), { target: { value: '24h' } })
      const key = [...form.querySelectorAll('button')].find((b) => plain(b.textContent) === button)
      expect(key, [...form.querySelectorAll('button')].map((b) => b.textContent).join(' / ')).toBeDefined()
      await act(async () => { fireEvent.click(key!) })
      expect(plain(within(form).getByRole('status').textContent)).toContain(line)
    } finally { await setLocale('en') }
  })

  it('Standing access with a single profile says to add an account first', async () => {
    script(grantsList({ profiles: [{ profileId: 'p-a', name: 'Personal', isActive: true }] }))
    await act(async () => { render(<AccountsSettings />) })
    expect(screen.getByTestId('standing-form')).toHaveTextContent('Add a second account first.')
  })

  it('shared-profile chip appears only where two accounts were seen, names them (masked) and jumps to Add an account', async () => {
    script(grantsList())
    await act(async () => { render(<AccountsSettings />) })
    expect(screen.queryByTestId('multi-account-chip')).not.toBeInTheDocument()
    script(grantsList({ multiAccount: [{ profileId: 'p-a', profileName: 'Personal', origin: 'https://multi.localhost', accounts: ['ali...@multi.test', 'b...@multi.test'] }] }))
    let handler!: (e: unknown) => void
    onEvent = cb => { handler = cb; return () => undefined }
    await act(async () => { render(<AccountsSettings />) })
    await act(async () => { handler({ type: 'notice', tpl: 'profile.add_account_step' }) })
    const chip = screen.getByTestId('multi-account-chip')
    expect(chip).toHaveTextContent('2 accounts in this profile cannot be kept separate. Use a separate profile for each.')
    expect(chip).toHaveTextContent('multi.localhost in Personal: ali...@multi.test and b...@multi.test')
    fireEvent.click(within(chip).getByRole('button', { name: 'Add a profile for the second account' }))
    expect(screen.getAllByLabelText('Email of the account').at(-1)).toHaveFocus()
  })

  it('reloads on grant and profile events', async () => {
    script(grantsList())
    let handler!: (e: unknown) => void
    onEvent = cb => { handler = cb; return () => undefined }
    await act(async () => { render(<AccountsSettings />) })
    const n = () => invoke.mock.calls.filter(c => c[0] === 'grants.list').length
    const before = n()
    await act(async () => { handler({ type: 'grant.changed' }) })
    await act(async () => { handler({ type: 'notice', tpl: 'profile.request_closed' }) })
    await act(async () => { handler({ type: 'notice', tpl: 'something.else' }) })
    await act(async () => { handler({ type: 'step' }) })
    expect(n()).toBe(before + 2)
  })
})

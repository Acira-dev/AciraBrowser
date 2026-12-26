// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// ACCT2 (founder, live build): Sign out is where people look (More options, last item, the account's e-mail above it; the card's own button), signed out the menu lists only what works plus Sign in,
// and the agent's account says in one quiet line that it is not the browser's account (and inside the browser's Settings window its heading says "Acira account for your AI").
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { resetGateForTests, setGateSnapshot } from '../features/account/gate'
import { initialSnapshot, type AccountSnapshot } from '../features/account/model'
import { PlanBody } from '../features/account/PlanSection'
import { useAccount } from '../features/account/useAccount'
import { HeaderMore } from './App'

const signedIn = (): AccountSnapshot => { const b = initialSnapshot(); return { ...b, account: { ...b.account, signedIn: true, userId: 'u1', plan: 'free', status: 'none', emailMasked: 'j***@example.com' }, fetchedAt: 1 } }
const info = { configured: true, authProviders: [], signInPending: false, captcha: false, legal: {}, offer: null, reporting: {} }
let state: AccountSnapshot
let calls: string[]
beforeEach(() => {
  calls = []
  state = signedIn()
  setIpcForTests({
    available: true,
    invoke: (async (name: string) => { calls.push(name); if (name === 'account.signOut') state = initialSnapshot(); return name === 'account.state' || name === 'account.refresh' ? state : name === 'account.info' ? info : { ok: true } }) as never,
    onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never, onChunk: (() => () => undefined) as never,
  } as never)
  resetGateForTests()
  appStore.set(s => ({ ...s, surface: 'side' }))
})
afterEach(() => setIpcForTests(undefined))
const menu = () => render(<HeaderMore expanded={false} onToggleExpand={() => undefined} />)
const names = () => screen.getAllByRole('menuitem', { hidden: true }).map(e => e.getAttribute('aria-label'))

describe('ACCT2 menu', () => {
  it('signed in: the last item is Sign out with the e-mail above it, and it signs out', async () => {
    setGateSnapshot(signedIn(), true)
    menu()
    expect(screen.getByTestId('menu-account-email')).toHaveTextContent('j***@example.com')
    expect(names().at(-1)).toBe('Sign out')
    await act(async () => { fireEvent.click(screen.getByTestId('menu-signout')) })
    expect(calls).toContain('account.signOut')
  })
  it('signed out: no Rules, Audit log, Backtest or Passwords; Sign in is offered', () => {
    setGateSnapshot(initialSnapshot(), true)
    menu()
    for (const id of ['menu-rules', 'menu-auditlog', 'menu-backtest', 'menu-vault', 'menu-signout']) expect(screen.queryByTestId(id)).toBeNull()
    expect(screen.getByTestId('menu-signin')).toBeInTheDocument()
    expect(names()).toContain('Settings')
  })
})

function Body() { const account = useAccount(); return <PlanBody account={account} /> }
describe('ACCT2 labels', () => {
  it('the sign-in screen carries the "agent only" line', async () => {
    state = initialSnapshot()
    render(<Body />)
    expect(await screen.findByTestId('agent-only-note')).toHaveTextContent(/does not sign this browser profile in and does not turn on sync/)
  })
  it('the signed-in card too: a plain Sign out button and the same line', async () => {
    render(<Body />)
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeInTheDocument()
    expect(screen.getByTestId('agent-only-note')).toBeInTheDocument()
  })
  it('inside the browser\'s Settings window the heading says "Acira account for your AI"; beside a page it does not', async () => {
    appStore.set(s => ({ ...s, surface: 'settings' }))
    const v = render(<Body />)
    expect(await screen.findByTestId('agent-account-heading')).toHaveTextContent('Acira account for your AI')
    v.unmount()
    appStore.set(s => ({ ...s, surface: 'side' }))
    render(<Body />)
    await screen.findByTestId('agent-only-note')
    expect(screen.queryByTestId('agent-account-heading')).toBeNull()
  })
})
void vi

// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// ACCT-ID PHASE 1: the account chip: signed out = "Sign in" (never dead), signed in = picture or initials + first name + a menu with Sign out one click away; the name / picture arrive only as parsed data.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { AccountChip, chipInitial, chipLabel } from './AccountChip'
import { resetGateForTests, setGateSnapshot } from './gate'
import { initialSnapshot, normalizeSnapshot, type AccountSnapshot } from './model'
import { useSteppedBack } from '../../ui/stepBack'

const PNG = 'data:image/png;base64,iVBORw0KGgo='
const signedIn = (account: Partial<AccountSnapshot['account']> = {}, over: Partial<AccountSnapshot> = {}): AccountSnapshot => {
  const base = initialSnapshot()
  return { ...base, account: { ...base.account, signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan: 'free', status: 'none', ...account }, ...over }
}
let calls: string[] = []
beforeEach(() => {
  resetGateForTests(); calls = []
  setIpcForTests({ available: true, invoke: (async (name: string) => { calls.push(name); return name === 'account.state' ? initialSnapshot() : name === 'account.info' ? { configured: true } : { ok: true } }) as unknown as IpcClient['invoke'] })
})
afterEach(() => { cleanup(); setIpcForTests(undefined) })
const chip = () => <AccountChip onSignIn={() => calls.push('open-signin')} onSettings={() => calls.push('open-plan')} />

describe('the account chip', () => {
  it('signed out the chip is the Sign in entry and opens the sign-in step', () => {
    setGateSnapshot(initialSnapshot(), true)
    render(chip())
    fireEvent.click(screen.getByTestId('account-chip-signin'))
    expect(calls).toContain('open-signin')
  })
  it('while its menu is open the box under it is not live, and with a key it is back at once', () => {
    const Box = () => <div data-testid="box" inert={useSteppedBack()} />
    setGateSnapshot(signedIn(), true); render(<>{chip()}<Box /></>)
    const live = () => !screen.getByTestId('box').hasAttribute('inert'); expect(live()).toBe(true)
    fireEvent.click(screen.getByTestId('account-chip')); expect(live()).toBe(false)
    fireEvent.keyDown(document.body, { key: 'Escape' }); expect(screen.getByTestId('account-chip')).toHaveAttribute('aria-expanded', 'false'); expect(live()).toBe(true)
  })
  it('a build without an account service shows no chip at all', () => {
    setGateSnapshot(initialSnapshot(), false)
    const { container } = render(chip())
    expect(container).toBeEmptyDOMElement()
  })
  it('signed in: first name and picture in the chip; the menu shows name, e-mail and Sign out', () => {
    setGateSnapshot(signedIn({ name: 'Jordan Avery Smith', picture: PNG }), true)
    const { container } = render(chip())
    // RULED 14 Dec 2026 (design lead, SMOOTH-LIST row 33, ACCT-ID6): the chip is the avatar only (no "F f"); the name is in its label and the menu
    expect(screen.getByTestId('account-chip')).toHaveAttribute('aria-label', expect.stringContaining('Jordan Avery Smith'))
    expect(screen.getByTestId('account-chip').textContent).toBe('')
    expect(container.querySelector('img.ap-acc-avatar')).toHaveAttribute('src', PNG)
    fireEvent.click(screen.getByTestId('account-chip'))
    expect(screen.getByTestId('account-chip')).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('chip-email')).toHaveTextContent('j***@example.com')
    expect(screen.getByTestId('chip-signout')).toBeInTheDocument()
  })
  it('no picture: the initial on a colour; no name: the e-mail start; a long name is cut with an ellipsis', () => {
    setGateSnapshot(signedIn({ name: undefined }), true)
    const { container } = render(chip())
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('.ap-acc-avatar')).toHaveTextContent('J')
    expect(screen.getByTestId('account-chip').textContent).toBe('J') // the initial once (row 33)
    expect(chipLabel('Bartholomew-Maximilian-Wellington', undefined).endsWith('…')).toBe(true)
    expect([...chipLabel('Bartholomew-Maximilian-Wellington', undefined)]).toHaveLength(18)
    expect(chipInitial('élodie', undefined)).toBe('É')
  })
  it('Sign out from the chip ends the session and the chip goes back to Sign in', async () => {
    setGateSnapshot(signedIn({ name: 'Jordan' }), true)
    setIpcForTests({ available: true, invoke: (async (name: string) => { calls.push(name); if (name === 'account.state') return initialSnapshot(); if (name === 'account.info') return { configured: true }; return { ok: true } }) as unknown as IpcClient['invoke'] })
    render(chip())
    fireEvent.click(screen.getByTestId('account-chip'))
    await act(async () => { fireEvent.click(screen.getByTestId('chip-signout')) })
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(calls).toContain('account.signOut')
    expect(screen.getByTestId('account-chip-signin')).toBeInTheDocument()
  })
  it('only a small image data URL is ever drawn (a link or a script is dropped when the snapshot is parsed)', () => {
    const base = signedIn({ name: 'A' })
    expect(normalizeSnapshot({ ...base, account: { ...base.account, picture: 'https://evil.example/x.png' } }).account.picture).toBeUndefined()
    expect(normalizeSnapshot({ ...base, account: { ...base.account, picture: 'data:image/svg+xml;base64,AAAA' } }).account.picture).toBeUndefined()
    expect(normalizeSnapshot({ ...base, account: { ...base.account, picture: PNG } }).account.picture).toBe(PNG)
    expect(normalizeSnapshot({ ...base, account: { ...base.account, name: '  ' } }).account.name).toBeUndefined()
  })
  it('a second profile\'s window shows only its own account (the snapshot is per window; nothing of the first is kept)', () => {
    setGateSnapshot(signedIn({ name: 'Alice' }), true)
    const a = render(chip())
    expect(screen.getByTestId('account-chip')).toHaveAttribute('aria-label', expect.stringContaining('Alice'))
    a.unmount(); resetGateForTests()
    setGateSnapshot(initialSnapshot(), true)
    render(chip())
    expect(screen.queryByText('Alice')).toBeNull()
    expect(screen.getByTestId('account-chip-signin')).toBeInTheDocument()
  })
})
void vi

describe('ACCT-ID3 L1: a name never hides anything', () => {
  it('invisible and direction characters are stripped before a name is shown (chip, menu, dialog)', () => {
    const s = normalizeSnapshot({ account: { signedIn: true, userId: 'u1', plan: 'free', status: 'none', name: 'Jo\u202ehn\u200b \u2066Avery\ufeff' } })
    expect(s.account.name).toBe('Jo hn Avery')
  })
})

// DSNB8 P6 (audit 6): a ring on "Sign out" right after the menu opens is for the keyboard only. A press, a touch, a screen reader or a script that clicks (click detail 0) leaves
// the focus on the menu itself; Enter / Space on the chip puts it on the first row.
describe('account menu: where focus goes on open', () => {
  const focusAfter = (open: () => void): string | null => {
    setGateSnapshot(signedIn({ name: 'Jordan' }), true)
    render(chip())
    act(() => open())
    return document.activeElement?.getAttribute('data-testid') ?? null
  }
  it('a click with no key before it (pointer, touch, script) focuses the menu, not Sign out', () => {
    expect(focusAfter(() => { fireEvent.click(screen.getByTestId('account-chip')) })).toBe('account-chip-menu')
  })
  it('a press then a click focuses the menu', () => {
    expect(focusAfter(() => { fireEvent.pointerDown(screen.getByTestId('account-chip')); fireEvent.click(screen.getByTestId('account-chip'), { detail: 1 }) })).toBe('account-chip-menu')
  })
  it('a key then the click (Enter / Space) leaves focus for the first row to take', async () => {
    setGateSnapshot(signedIn({ name: 'Jordan' }), true)
    render(chip())
    act(() => { fireEvent.keyDown(screen.getByTestId('account-chip'), { key: 'Enter' }); fireEvent.click(screen.getByTestId('account-chip')) })
    await waitFor(() => expect(document.activeElement?.getAttribute('data-testid')).toBe('chip-see-plans')) // PLANS (24 Dec 2026): See plans, under the credits line, is the menu's first row now; Plan and usage follows, above Sign out
  })
})

// review D27: since 21 Dec the account menu had no plate and no place. It is one of the top line's menus again: their glass (au-top, its content in au-top__in), and while closed it is not shown.
describe('the account menu is one of the top line\'s menus', () => {
  it('open: on the top line\'s glass with its content inside; closed: not shown', () => {
    setGateSnapshot(signedIn({ name: 'Jordan' }), true)
    render(chip())
    const menu = screen.getByTestId('account-chip-menu')
    expect(menu.hasAttribute('data-open')).toBe(false)
    act(() => { fireEvent.click(screen.getByTestId('account-chip')) })
    expect(menu.classList.contains('au-top')).toBe(true)
    expect(menu.hasAttribute('data-open')).toBe(true)
    expect(menu.querySelector(':scope > .au-top__in [data-testid=chip-signout]')).toBeTruthy()
    act(() => { fireEvent.keyDown(window, { key: 'Escape' }) })
    expect(menu.hasAttribute('data-open')).toBe(false)
  })
  it('a press beside it closes it: a mouse at its press, a finger or a pen at its tap; a press inside does not', () => {
    setGateSnapshot(signedIn({ name: 'Jordan' }), true)
    render(chip())
    const menu = screen.getByTestId('account-chip-menu')
    const fire = (el: Element, type: string, init: Record<string, unknown> = {}) => act(() => { el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), init)) })
    for (const kind of ['mouse', 'touch', 'pen']) {
      act(() => { fireEvent.click(screen.getByTestId('account-chip')) })
      fire(screen.getByTestId('chip-email'), 'pointerdown', { pointerType: kind }); fire(screen.getByTestId('chip-email'), 'mousedown'); fire(screen.getByTestId('chip-email'), 'click')
      expect(menu.hasAttribute('data-open'), `${kind}, inside`).toBe(true)
      fire(document.body, 'pointerdown', { pointerType: kind }); fire(document.body, 'mousedown')
      expect(menu.hasAttribute('data-open'), `${kind}, at the press`).toBe(kind !== 'mouse')
      if (kind !== 'mouse') fire(document.body, 'click')
      expect(menu.hasAttribute('data-open'), `${kind}, after it`).toBe(false)
    }
  })
})

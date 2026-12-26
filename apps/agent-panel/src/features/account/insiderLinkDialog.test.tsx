// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// ACCT-ID PHASE 4: the first-link question: shown only when the device says "ask", never while a task waits on an approval card, "Link" binds (the only way), "Use another account" signs out, Escape / close = not now.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ApprovalRequest, ProfileRef, RunEvent } from '@contracts'
import { setIpcForTests } from '../../ipc/client'
import { ingestEvents, resetRunsForTests } from '../../state/runs'
import { resetGateForTests, setGateSnapshot } from './gate'
import { initialSnapshot, type AccountSnapshot } from './model'
import { InsiderLinkDialog } from './InsiderLinkDialog'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const approval: ApprovalRequest = { id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'purchase', tpl: 't', values: { name: 'Place order' }, origin: 'https://shop.example', ruleIds: [], whyTpl: 'w', digest: 'd', choices: ['allow_once'], notInRequest: false }
const base = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: seq })
const asking = (over: Partial<AccountSnapshot['account']> = {}): AccountSnapshot => { const b = initialSnapshot(); return { ...b, account: { ...b.account, signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan: 'free', status: 'none', name: 'Jordan Avery', insiderLink: 'ask', ...over } } }
let calls: Array<[string, unknown]> = []
let answer: (name: string, payload: unknown) => unknown
beforeEach(() => {
  resetGateForTests(); resetRunsForTests(); calls = []
  answer = (name) => (name === 'account.state' ? initialSnapshot() : name === 'account.info' ? { configured: true } : { ok: true })
  setIpcForTests({ available: true, invoke: (async (name: string, payload: unknown) => { calls.push([name, payload]); return answer(name, payload) }) as never } as never)
})
afterEach(() => { cleanup(); setIpcForTests(undefined); resetRunsForTests() })

describe('the first-link question', () => {
  it('shows the account and the plain sentence only when the device asks', () => {
    setGateSnapshot(asking({ insiderLink: undefined }), true)
    const { rerender } = render(<InsiderLinkDialog />)
    expect(screen.queryByTestId('insider-link-dialog')).toBeNull()
    act(() => setGateSnapshot(asking(), true))
    rerender(<InsiderLinkDialog />)
    const d = screen.getByTestId('insider-link-dialog')
    expect(d).toHaveAttribute('role', 'dialog'); expect(d).toHaveTextContent('Link your insider status to this account?')
    expect(screen.getByTestId('insider-link-account')).toHaveTextContent('Jordan Avery')
    expect(screen.getByTestId('insider-link-account')).toHaveTextContent('j***@example.com')
    expect(d.textContent).not.toMatch(/\bID\b/)
  })
  it('never while a task waits on an approval card; it comes after', () => {
    setGateSnapshot(asking(), true)
    act(() => { ingestEvents([{ ...base(1), type: 'run.state', state: 'running' }, { ...base(2), type: 'approval.requested', approval } as RunEvent]) })
    render(<InsiderLinkDialog />)
    expect(screen.queryByTestId('insider-link-dialog')).toBeNull()
    act(() => { ingestEvents([{ ...base(3), type: 'approval.resolved', id: 'a1', choice: 'allow_once', via: 'panel' }]) })
    expect(screen.getByTestId('insider-link-dialog')).toBeInTheDocument()
  })
  it('Link to this account sends the link answer and nothing else of account state changes by itself', async () => {
    setGateSnapshot(asking(), true)
    render(<InsiderLinkDialog />)
    fireEvent.click(screen.getByTestId('insider-link-link'))
    await waitFor(() => expect(calls.some(([n]) => n === 'account.state')).toBe(true))
    expect(calls.find(([n]) => n === 'account.insiderLink')?.[1]).toEqual({ action: 'link' })
    expect(calls.some(([n]) => n === 'account.signOut')).toBe(false)
  })
  it('a link that could not be made says so and stays open', async () => {
    answer = (name) => (name === 'account.insiderLink' ? { ok: false } : name === 'account.state' ? asking() : name === 'account.info' ? { configured: true } : { ok: true })
    setGateSnapshot(asking(), true)
    render(<InsiderLinkDialog />)
    fireEvent.click(screen.getByTestId('insider-link-link'))
    expect(await screen.findByTestId('insider-link-failed')).toHaveTextContent('could not be linked just now')
    expect(screen.getByTestId('insider-link-link')).toHaveTextContent('Try again')
    expect(screen.getByTestId('insider-link-dialog')).toBeInTheDocument()
  })
  it('Use another account signs out and links nothing', async () => {
    setGateSnapshot(asking(), true)
    render(<InsiderLinkDialog />)
    fireEvent.click(screen.getByTestId('insider-link-other'))
    await waitFor(() => expect(calls.some(([n]) => n === 'account.signOut')).toBe(true))
    expect(calls.some(([n, p]) => n === 'account.insiderLink' && (p as { action: string }).action === 'link')).toBe(false)
  })
  it('Escape and the close button are "not now": the later answer is sent, never the link', async () => {
    setGateSnapshot(asking(), true)
    render(<InsiderLinkDialog />)
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(calls.find(([n]) => n === 'account.insiderLink')?.[1]).toEqual({ action: 'later' }))
    cleanup(); calls = []; setGateSnapshot(asking(), true)
    render(<InsiderLinkDialog />)
    fireEvent.click(screen.getByTestId('insider-link-close'))
    await waitFor(() => expect(calls.find(([n]) => n === 'account.insiderLink')?.[1]).toEqual({ action: 'later' }))
    expect(calls.some(([n, p]) => n === 'account.insiderLink' && (p as { action: string }).action === 'link')).toBe(false)
  })
})

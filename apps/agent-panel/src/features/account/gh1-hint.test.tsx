// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// GH1: while a provider sign-in waits, the card is quiet until the host says the provider did not send the person back and the one automatic resume did not help; then it says one plain sentence and
// offers Continue (the same restart a second click on the provider button was). The hint crosses IPC as 'press_continue' or nothing; anything else is dropped.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { PlanSection } from './PlanSection'
import { PlansPage } from './PlansPage'
import { resetGateForTests } from './gate'
import { initialSnapshot, normalizeInfo, type AccountSnapshot } from './model'

let state: AccountSnapshot
let info: Record<string, unknown>
let invoke: ReturnType<typeof vi.fn>
const setup = (more: Record<string, unknown> = {}) => {
  state = { ...initialSnapshot() }
  info = { configured: true, authProviders: ['github'], signInPending: true, signInEnd: null, signInTab: true, insiderCertificate: false, captcha: false, ...more }
  invoke = vi.fn(async (name: string) => (name === 'account.info' ? info : name === 'account.state' || name === 'account.refresh' ? state : { ok: true }))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
}
beforeEach(() => { try { window.localStorage.clear() } catch { /* none */ } resetGateForTests() })
afterEach(() => { setIpcForTests(undefined); vi.useRealTimers() })

describe('GH1: the waiting card when the provider did not send the person back', () => {
  it('stays quiet while nothing is wrong, then says one sentence and offers Continue once the host reports the hint', async () => {
    setup()
    render(<><PlanSection /><PlansPage /></>)
    const start = await screen.findByRole('button', { name: 'Continue with GitHub' })
    await act(async () => { fireEvent.click(start) })
    await screen.findByText('Finish signing in in the tab we opened.')
    expect(screen.queryByText(/did not send you back/)).toBeNull()
    info.signInHint = 'press_continue'
    const sentence = await screen.findByText('GitHub did not send you back to Acira. Press Continue below to finish signing in.', undefined, { timeout: 4000 })
    expect(sentence).toBeInTheDocument()
    const calls = () => invoke.mock.calls.filter(c => c[0] === 'account.signIn').length
    const before = calls()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue with GitHub' })) })
    expect(calls()).toBe(before + 1) // the same restart as pressing the provider button again
    expect(invoke.mock.calls.filter(c => c[0] === 'account.signIn').at(-1)?.[1]).toEqual(expect.objectContaining({ kind: 'oauth', provider: 'github' }))
  })

  it('only the known hint crosses IPC', () => {
    expect(normalizeInfo({ signInHint: 'press_continue' }).signInHint).toBe('press_continue')
    expect(normalizeInfo({ signInHint: 'https://github.example/login?state=x' }).signInHint).toBeUndefined()
    expect(normalizeInfo({}).signInHint).toBeUndefined()
  })
})

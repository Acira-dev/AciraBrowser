// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE settings rows: the kill switch, the limits, the masking switches, and what an organisation set shown locked ("Set by your organisation").
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EnterpriseSettings, type EnterpriseStatusView } from './EnterpriseSettings'
import { setIpcForTests } from '../../ipc/client'

const base = (over: Partial<EnterpriseStatusView> = {}): EnterpriseStatusView => ({
  managed: { state: 'none', failClosed: false, message: null, weakLocation: false, signed: false, locked: { limits: {}, masking: {}, recording: null, mode: null } },
  kill: { paused: false },
  limits: [
    { name: 'actionsPerMinute', limit: 120, source: 'user', user: null, managed: null },
    { name: 'actionsPerTask', limit: 800, source: 'user', user: null, managed: null },
    { name: 'sitesPerTask', limit: 40, source: 'user', user: null, managed: null },
    { name: 'allowsInARow', limit: 30, source: 'user', user: null, managed: null },
    { name: 'spendApprovalsPerDay', limit: 10, source: 'user', user: null, managed: null },
    { name: 'runMinutes', limit: 180, source: 'user', user: null, managed: null },
  ],
  masking: { categories: [{ id: 'cards', on: true, locked: false }, { id: 'ibans', on: true, locked: false }, { id: 'national', on: true, locked: false }, { id: 'keys', on: true, locked: false }, { id: 'emails', on: false, locked: false }, { id: 'phones', on: false, locked: false }], custom: 0, masked: {} },
  audit: { folder: null, writing: false },
  ...over,
})

function mount(initial: EnterpriseStatusView) {
  let status = initial
  const calls: Array<{ name: string; payload: unknown }> = []
  setIpcForTests({
    invoke: vi.fn(async (name: string, payload: unknown) => {
      calls.push({ name, payload })
      if (name === 'enterprise.pause') status = { ...status, kill: { paused: true, source: 'settings' } }
      if (name === 'enterprise.resume') status = { ...status, kill: { paused: false } }
      return status
    }),
  } as never)
  render(<EnterpriseSettings />)
  return calls
}
afterEach(() => { cleanup(); setIpcForTests(undefined) })

describe('Settings > limits and sensitive data', () => {
  it('pauses and resumes the agent', async () => {
    const calls = mount(base())
    fireEvent.click(await screen.findByTestId('ent-pause'))
    await screen.findByTestId('ent-resume')
    expect(calls.map((c) => c.name)).toContain('enterprise.pause')
    fireEvent.click(screen.getByTestId('ent-resume'))
    await screen.findByTestId('ent-pause')
  })
  it('a limit the person types is sent; a masking switch is sent', async () => {
    const calls = mount(base())
    fireEvent.change(await screen.findByTestId('ent-limit-actionsPerTask'), { target: { value: '50' } })
    await waitFor(() => expect(calls.some((c) => c.name === 'enterprise.set' && JSON.stringify(c.payload) === JSON.stringify({ limits: { actionsPerTask: 50 } }))).toBe(true))
    fireEvent.click(screen.getByTestId('ent-mask-emails'))
    await waitFor(() => expect(calls.some((c) => c.name === 'enterprise.set' && JSON.stringify(c.payload) === JSON.stringify({ masking: { emails: true } }))).toBe(true))
  })
  it('what an organisation set is shown locked with one plain line', async () => {
    const s = base({
      managed: { state: 'ok', failClosed: false, message: null, weakLocation: false, signed: true, locked: { limits: { actionsPerTask: 100 }, masking: { cards: true }, recording: 'always', mode: 'ask_first' } },
      limits: base().limits.map((l) => (l.name === 'actionsPerTask' ? { ...l, limit: 100, source: 'managed' as const, managed: 100 } : l)),
      masking: { ...base().masking, categories: base().masking.categories.map((c) => (c.id === 'cards' ? { ...c, locked: true } : c)) },
    })
    mount(s)
    expect(await screen.findByTestId('ent-locked-actionsPerTask')).toBeTruthy()
    expect((screen.getByTestId('ent-mask-cards') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByTestId('ent-mask-ibans') as HTMLInputElement).disabled).toBe(false)
    expect(screen.getByTestId('ent-managed').textContent).toMatch(/organization/)
  })
  it('an unusable strict policy says the agent is off', async () => {
    mount(base({ managed: { state: 'untrusted', failClosed: true, message: 'The policy file from your organisation is not signed correctly, so the agent is off.', weakLocation: false, signed: false, locked: { limits: {}, masking: {}, recording: null, mode: null } } }))
    expect((await screen.findByTestId('ent-managed')).textContent).toMatch(/agent is off/)
  })
})

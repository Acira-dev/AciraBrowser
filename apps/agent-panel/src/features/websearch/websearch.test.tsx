// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// A2: Settings > Web search (provider, write-only key, Test) and Settings > Privacy "Let Acira search my history and bookmarks".
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { AgentDataAccess } from '../agentdata/AgentDataAccess'
import { PrivacySection } from '../replay/PrivacySection'
import { feature } from './index'
import { SearchSettings } from './SearchSettings'

type Call = { name: string; payload: any }

function install(state: Record<string, unknown>, extra: (name: string, payload: any) => unknown = () => undefined) {
  const calls: Call[] = []
  const invoke = vi.fn(async (name: string, payload?: any) => {
    calls.push({ name, payload })
    const x = extra(name, payload)
    if (x !== undefined) return x
    if (name === 'settings.get') return payload?.key ? (state[payload.key] ?? null) : { ...state }
    if (name === 'settings.set') {
      if (payload.key === 'searchApiKey') { state.searchKeySet = Boolean(payload.value); return { ok: true, keySet: Boolean(payload.value) } }
      state[payload.key] = payload.value
      return { ok: true }
    }
    return null
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
  return calls
}

afterEach(() => setIpcForTests(undefined))

describe('Web search settings', () => {
  it('registers a settings section "Web search"', () => {
    expect(feature.settings).toMatchObject({ id: 'websearch', title: 'Web search' })
  })

  it('offers Built in (default), Brave, Tavily, Exa; the built-in choice shows no key field', async () => {
    install({})
    render(<SearchSettings />)
    const select = (await screen.findByLabelText('Search with')) as HTMLSelectElement
    expect([...select.options].map((o) => o.textContent)).toEqual(['Built in (no key needed)', 'Brave Search', 'Tavily', 'Exa'])
    expect(select.value).toBe('')
    expect(screen.queryByLabelText(/API key/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Test' })).toBeEnabled()
  })

  it('choosing a keyed provider saves searchProvider and reveals a password field; the key is saved write-only and cleared from the field', async () => {
    const calls = install({ searchProvider: '' })
    render(<SearchSettings />)
    fireEvent.change(await screen.findByLabelText('Search with'), { target: { value: 'brave' } })
    await waitFor(() => expect(calls.some((c) => c.name === 'settings.set' && c.payload.key === 'searchProvider' && c.payload.value === 'brave')).toBe(true))
    const field = (await screen.findByLabelText('API key')) as HTMLInputElement
    expect(field.type).toBe('password')
    expect(screen.getByRole('button', { name: 'Save key' })).toBeDisabled()
    fireEvent.change(field, { target: { value: 'BSA-secret-123' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }))
    await screen.findByText(/Key saved/)
    expect(calls.find((c) => c.payload?.key === 'searchApiKey')?.payload.value).toBe('BSA-secret-123')
    // the field is emptied, and the key is not echoed anywhere on the page
    expect((screen.getByLabelText(/API key \(saved/) as HTMLInputElement).value).toBe('')
    expect(document.body.textContent).not.toContain('BSA-secret-123')
    expect(screen.getByRole('button', { name: 'Remove key' })).toBeInTheDocument()
  })

  it('shows only "a key is saved" when one exists (never the key); Remove key clears it', async () => {
    const calls = install({ searchProvider: 'tavily', searchKeySet: true })
    render(<SearchSettings />)
    expect(await screen.findByLabelText(/API key \(saved/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove key' }))
    await screen.findByText(/Key removed/)
    expect(calls.find((c) => c.payload?.key === 'searchApiKey')?.payload.value).toBe('')
    expect(screen.queryByRole('button', { name: 'Remove key' })).toBeNull()
  })

  it('Test sends the typed key without saving it and shows the answer; a failure shows the reason', async () => {
    let answer: unknown = { ok: true, provider: 'Brave Search', count: 1 }
    const calls = install({ searchProvider: 'brave' }, (name, payload) => (name === 'settings.set' && payload.key === 'searchTest' ? answer : undefined))
    render(<SearchSettings />)
    fireEvent.change(await screen.findByLabelText('API key'), { target: { value: 'typed-key' } })
    fireEvent.click(screen.getByRole('button', { name: 'Test' }))
    await screen.findByText(/It works: Brave Search answered/)
    const test = calls.find((c) => c.payload?.key === 'searchTest')!
    expect(test.payload.value).toEqual({ provider: 'brave', apiKey: 'typed-key' })
    expect(calls.some((c) => c.payload?.key === 'searchApiKey')).toBe(false) // testing never saves
    answer = { ok: false, message: 'Brave Search answered HTTP 401 (the key was rejected)' }
    fireEvent.click(screen.getByRole('button', { name: 'Test' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toMatch(/the key was rejected/)
  })

  it('a rejected write (no secure storage) is shown plainly', async () => {
    install({ searchProvider: 'exa' }, (name, payload) => {
      if (name === 'settings.set' && payload.key === 'searchApiKey') throw new Error('secure_storage_unavailable: this computer cannot encrypt the key, so it was not saved')
      return undefined
    })
    render(<SearchSettings />)
    fireEvent.change(await screen.findByLabelText('API key'), { target: { value: 'k' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }))
    expect((await screen.findByRole('alert')).textContent).toBe('this computer cannot encrypt the key, so it was not saved')
  })
})

describe('Privacy: let the agent search my history and bookmarks', () => {
  it('is ON by default (nothing saved yet)', async () => {
    install({})
    render(<AgentDataAccess />)
    const box = (await screen.findByLabelText('Let Acira search my history and bookmarks')) as HTMLInputElement
    await waitFor(() => expect(box).toBeEnabled())
    expect(box.checked).toBe(true)
  })

  it('turning it off saves agentBrowserData:false; a saved false is shown as off; a failed save rolls back', async () => {
    const calls = install({ agentBrowserData: false })
    render(<AgentDataAccess />)
    const box = (await screen.findByLabelText('Let Acira search my history and bookmarks')) as HTMLInputElement
    await waitFor(() => expect(box.checked).toBe(false))
    fireEvent.click(box)
    await waitFor(() => expect(calls.some((c) => c.name === 'settings.set' && c.payload.key === 'agentBrowserData' && c.payload.value === true)).toBe(true))
    expect(box.checked).toBe(true)
    fireEvent.click(box)
    await waitFor(() => expect(calls.some((c) => c.payload?.key === 'agentBrowserData' && c.payload.value === false)).toBe(true))

    install({}, (name) => { if (name === 'settings.set') throw new Error('nope'); return undefined })
    render(<AgentDataAccess />)
    const second = (await screen.findAllByLabelText('Let Acira search my history and bookmarks')).at(-1) as HTMLInputElement
    await waitFor(() => expect(second).toBeEnabled())
    fireEvent.click(second)
    await screen.findByText('That setting could not be saved.')
    expect(second.checked).toBe(true)
  })

  it('is part of Settings > Privacy & recording', async () => {
    install({ recordingEnabled: false }, (name) => (name === 'recordings.usage' ? { frames: 0, bytes: 0, runs: 0 } : undefined))
    render(<PrivacySection />)
    expect(await screen.findByLabelText('Let Acira search my history and bookmarks')).toBeInTheDocument()
  })
})

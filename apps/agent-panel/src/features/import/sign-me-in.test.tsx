// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// IMP-1 "Sign me in": after an import the panel offers the sites the person uses most that still need a sign-in. One button sends ONE fixed message in the
// person's name; the agent then opens each sign-in page and uses the existing hand-off (the person types, or their saved login with Windows Hello).
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore, openSettings } from '../../state/app'
import { ImportSection } from './ImportSection'
import { normalizeRun, normalizeSignInSites, signMeInMessage } from './wizard-model'

const offers = { bookmarks: true, history: true, searchEngines: true, passwords: true, cookies: true, tabs: true, extensions: false, addresses: false }
const SCAN = { platform: 'win32', browsers: [{ browser: 'Chrome', family: 'chromium', sources: [{ id: 'c1', name: 'Work', offers }] }], profiles: [{ id: 'profile-personal', name: 'Personal' }], activeProfileId: 'profile-personal', ai: {}, notes: [] }
const SITES = [
  { host: 'github.com', loginUrl: 'https://github.com/login', visits: 40, why: 'login_page' },
  { host: 'bank.example', loginUrl: 'https://bank.example/', visits: 12, why: 'saved_login' },
  { host: 'mail.google.com', loginUrl: 'https://mail.google.com/', visits: 90, why: 'known' },
]
const RUN = { batches: [{ batchId: 'import-1', sourceId: 'c1', browser: 'Chrome', name: 'Work', profileName: 'Personal', results: [{ category: 'history', status: 'imported', count: 300 }], signInSites: SITES }] }

let invoke: ReturnType<typeof vi.fn>
function install(run: unknown = RUN, sendFails = false) {
  invoke = vi.fn(async (name: string, payload?: any) => {
    if (name === 'import.hub') return payload?.action === 'scan' ? SCAN : payload?.action === 'run' ? run : {}
    if (name === 'import.sources') return []
    if (name === 'send' && sendFails) throw new Error('no model')
    return { ok: true }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
}
beforeEach(() => localStorage.clear())
afterEach(() => setIpcForTests(undefined))

async function doImport() {
  render(<ImportSection />)
  await screen.findByTestId('wizard')
  fireEvent.click(screen.getByRole('button', { name: 'Import' }))
  return screen.findByTestId('results')
}

describe('model', () => {
  it('keeps only well-formed sign-in sites (https / http, no credentials, the address belongs to the host), at most eight', () => {
    const bad = [{ host: 'x.example', loginUrl: 'https://other.example/login', visits: 1, why: 'known' }, { host: 'y.example', loginUrl: 'javascript:alert(1)', visits: 1 }, { host: 'z.example', loginUrl: 'https://u:p@z.example/', visits: 1 }, null, 7, { host: 'ok.example', loginUrl: 'https://ok.example/login', visits: 3, why: 'login_page' }]
    expect(normalizeSignInSites(bad)).toEqual([{ host: 'ok.example', loginUrl: 'https://ok.example/login', visits: 3, why: 'login_page' }])
    expect(normalizeSignInSites(Array.from({ length: 20 }, (_, i) => ({ host: `s${i}.example`, loginUrl: `https://s${i}.example/`, visits: 1, why: 'known' })))).toHaveLength(8)
    expect(normalizeSignInSites('nope')).toEqual([])
    expect(normalizeRun(RUN)?.batches[0]?.signInSites).toHaveLength(3)
  })
  it('the message is fixed words plus the sign-in addresses; it tells the agent not to type any password itself', () => {
    const text = signMeInMessage(normalizeSignInSites(SITES))
    expect(text).toContain('1. https://github.com/login')
    expect(text).toContain('2. https://bank.example/')
    expect(text).toMatch(/saved login there, use it \(Windows Hello will ask me\)/)
    expect(text).toMatch(/Do not type any password, code or card detail yourself/)
    expect(text).toMatch(/hand control back/)
  })
})

describe('"Sign me in" after an import', () => {
  it('lists the sites, the most visited first, each with the reason, all ticked', async () => {
    install()
    await doImport()
    const card = await screen.findByTestId('sign-me-in')
    const rows = [...card.querySelectorAll('li')].map((li) => li.textContent)
    expect(rows[0]).toMatch(/mail\.google\.com.*usually needs a sign-in/)
    expect(rows[1]).toMatch(/github\.com.*you signed in here before/)
    expect(rows[2]).toMatch(/bank\.example.*you have a saved login/)
    for (const name of ['Sign in to mail.google.com', 'Sign in to github.com', 'Sign in to bank.example']) expect(screen.getByLabelText(name)).toBeChecked()
    expect(screen.getByText(/Acira never types a password it does not have/)).toBeInTheDocument()
  })

  it('"Sign in to these now" sends ONE message with the ticked sites, opens that chat and closes Settings', async () => {
    install()
    openSettings('import')
    await doImport()
    fireEvent.click(await screen.findByLabelText('Sign in to bank.example')) // untick one
    fireEvent.click(screen.getByRole('button', { name: /Sign in to these now \(2\)/ }))
    await waitFor(() => expect(invoke.mock.calls.some((c) => c[0] === 'send')).toBe(true))
    const sends = invoke.mock.calls.filter((c) => c[0] === 'send')
    expect(sends).toHaveLength(1)
    const text: string = sends[0]![1].text
    expect(text).toContain('https://mail.google.com/')
    expect(text).toContain('https://github.com/login')
    expect(text).not.toContain('bank.example')
    expect(sends[0]![1].chatId).toBeTruthy()
    // the new chat is open and Settings is closed
    await waitFor(() => expect(appStore.get().chatId).toBe(sends[0]![1].chatId))
    expect(appStore.get().view).toBe('chat')
    // nothing but addresses leaves: no credentials, no model-facing secrets
    expect(text).not.toMatch(/password\s*[:=]/i)
  })

  it('a failed start says so and keeps the card', async () => {
    install(RUN, true)
    await doImport()
    fireEvent.click(await screen.findByRole('button', { name: /Sign in to these now \(3\)/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Could not start/)
    expect(screen.getByTestId('sign-me-in')).toBeInTheDocument()
  })

  it('no card when nothing needs a sign-in', async () => {
    install({ batches: [{ ...RUN.batches[0], signInSites: [] }] })
    await doImport()
    expect(screen.queryByTestId('sign-me-in')).toBeNull()
  })
})

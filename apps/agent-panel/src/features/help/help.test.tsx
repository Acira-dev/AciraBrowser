// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Builder P2: Settings > Help & feedback. Send feedback (with a previewed, redacted diagnostics file), the OFF-by-default crash-report switch,
// the "not set up" state, and registration in the settings registry.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CANONICAL_SECTIONS, buildRegistry } from '../../app/registry'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { EMPTY_INFO } from '../account/model'
import { feature } from './index'
import { HelpSection } from './HelpSection'

const LINKS = { terms: 'https://acira.example/terms', privacy: 'https://acira.example/privacy', refund: null, support: 'https://acira.example/help', supportEmail: 'help@acira.example', source: null }
const PREVIEW = { ok: true, fileName: 'acira-diagnostics-20261116-180000Z.zip', bytes: 5200, files: [{ name: 'versions.json', bytes: 900 }, { name: 'settings.json', bytes: 400 }, { name: 'runs.json', bytes: 1200 }], excluded: ['task text and titles', 'the password vault'] }

let reporting: { crashReports: boolean; canReport: boolean }
let invoke: ReturnType<typeof vi.fn>
const calls = (name: string) => invoke.mock.calls.filter(c => c[0] === name)

beforeEach(() => {
  reporting = { crashReports: false, canReport: true }
  invoke = vi.fn(async (name: string, payload?: any) => {
    switch (name) {
      case 'account.info': return { ...EMPTY_INFO, configured: true, legal: LINKS, reporting }
      case 'diagnostics.preview': return PREVIEW
      case 'feedback.send': return { ok: true, diagnostics: payload?.includeDiagnostics === true }
      case 'feedback.settings': return typeof payload?.crashReports === 'boolean' ? { crashReports: payload.crashReports, canReport: true } : reporting
      default: return { ok: true }
    }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(() => { setIpcForTests(undefined) })

describe('Send feedback', () => {
  it('Send is disabled until there is text; it sends the text and contact through main and thanks the person', async () => {
    render(<HelpSection />)
    const send = await screen.findByRole('button', { name: 'Send' })
    expect(send).toBeDisabled()
    fireEvent.change(screen.getByLabelText('What happened, or what would you like?'), { target: { value: '  The approve button is hidden on small windows.  ' } })
    fireEvent.change(screen.getByLabelText(/Your email, if you want an answer/), { target: { value: 'jordan@example.com' } })
    expect(send).not.toBeDisabled()
    await act(async () => { fireEvent.click(send) })
    expect(invoke).toHaveBeenCalledWith('feedback.send', { message: 'The approve button is hidden on small windows.', contact: 'jordan@example.com', includeDiagnostics: false })
    expect(await screen.findByTestId('help-sent')).toHaveTextContent(/Thank you.*write back/)
    expect((screen.getByLabelText('What happened, or what would you like?') as HTMLTextAreaElement).value).toBe('') // the form is cleared after sending
  })

  it('ticking diagnostics shows EXACTLY which files would be attached and what is never included, before anything is sent', async () => {
    render(<HelpSection />)
    fireEvent.click(await screen.findByRole('checkbox', { name: /Include diagnostics/ }))
    const preview = await screen.findByTestId('help-diagnostics-preview')
    expect(preview).toHaveTextContent('versions.json')
    expect(preview).toHaveTextContent('runs.json')
    expect(preview).toHaveTextContent(/Never included: task text and titles, the password vault/)
    expect(screen.getByText(/No keys, passwords, page content or task text/)).toBeInTheDocument()
    expect(calls('feedback.send')).toHaveLength(0)
    fireEvent.change(screen.getByLabelText('What happened, or what would you like?'), { target: { value: 'It crashed.' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })) })
    expect(invoke).toHaveBeenCalledWith('feedback.send', { message: 'It crashed.', contact: undefined, includeDiagnostics: true })
    expect(await screen.findByTestId('help-sent')).toHaveTextContent('with the diagnostics file')
  })

  it('a failure is shown in plain words and the text is kept so nothing typed is lost', async () => {
    invoke.mockImplementation(async (name: string) => {
      if (name === 'feedback.send') throw new Error('Could not reach Acira. Check your connection and try again.')
      return name === 'account.info' ? { ...EMPTY_INFO, legal: LINKS, reporting } : { ok: true }
    })
    render(<HelpSection />)
    const box = await screen.findByLabelText('What happened, or what would you like?')
    fireEvent.change(box, { target: { value: 'Please keep this text.' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })) })
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach Acira')
    expect((box as HTMLTextAreaElement).value).toBe('Please keep this text.')
  })

  it('99 SETP-13: a build that cannot send shows no form (no disabled Send under "not set up"): only the support address to write to', async () => {
    reporting = { crashReports: false, canReport: false }
    render(<HelpSection />)
    expect(await screen.findByTestId('help-unavailable')).toHaveTextContent(/write to help@acira.example/)
    expect(screen.queryByLabelText('What happened, or what would you like?')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
    expect(screen.queryByText(/not set up in this build/)).toBeNull()
  })

  it('if the file list cannot be prepared it still says what the file is, without blocking the report', async () => {
    invoke.mockImplementation(async (name: string) => {
      if (name === 'diagnostics.preview') throw new Error('nope')
      return name === 'account.info' ? { ...EMPTY_INFO, legal: LINKS, reporting } : { ok: true }
    })
    render(<HelpSection />)
    fireEvent.click(await screen.findByRole('checkbox', { name: /Include diagnostics/ }))
    expect(await screen.findByText(/Could not list the files/)).toBeInTheDocument()
  })
})

describe('Anonymous crash reports', () => {
  it('is OFF by default and says plainly what a report holds', async () => {
    render(<HelpSection />)
    const toggle = await screen.findByRole('switch', { name: /Send an anonymous report when Acira crashes/ })
    expect(toggle).not.toBeChecked()
    expect(screen.getByText(/Off unless you turn it on/)).toBeInTheDocument()
    expect(screen.getByText(/Never your tasks, pages, accounts, passwords/)).toBeInTheDocument()
    expect(calls('feedback.settings')).toHaveLength(0) // nothing was changed by looking at it
  })

  it('turning it on and off goes through main, and the switch follows main’s answer', async () => {
    render(<HelpSection />)
    const toggle = await screen.findByRole('switch', { name: /Send an anonymous report/ })
    await act(async () => { fireEvent.click(toggle) })
    expect(invoke).toHaveBeenCalledWith('feedback.settings', { crashReports: true })
    await waitFor(() => expect(toggle).toBeChecked())
    await act(async () => { fireEvent.click(toggle) })
    expect(invoke).toHaveBeenCalledWith('feedback.settings', { crashReports: false })
    await waitFor(() => expect(toggle).not.toBeChecked())
  })

  it('it is not offered when the build cannot report (there is nowhere to send)', async () => {
    reporting = { crashReports: false, canReport: false }
    render(<HelpSection />)
    await screen.findByTestId('help-unavailable')
    expect(screen.queryByRole('switch', { name: /Send an anonymous report/ })).toBeNull()
  })

  it('a failure to save the choice is shown and the switch stays where main left it', async () => {
    invoke.mockImplementation(async (name: string) => {
      if (name === 'feedback.settings') throw new Error('Could not save that choice.')
      return name === 'account.info' ? { ...EMPTY_INFO, legal: LINKS, reporting } : { ok: true }
    })
    render(<HelpSection />)
    const toggle = await screen.findByRole('switch', { name: /Send an anonymous report/ })
    await act(async () => { fireEvent.click(toggle) })
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save that choice')
    expect(toggle).not.toBeChecked()
  })
})

describe('registration', () => {
  it('registers Help & feedback as a settings section that sorts before About', () => {
    expect(feature.settings).toMatchObject({ id: 'help', title: 'Help & feedback' })
    expect(CANONICAL_SECTIONS.map(s => s.id)).toEqual(expect.arrayContaining(['help']))
    expect(CANONICAL_SECTIONS.findIndex(s => s.id === 'help')).toBeLessThan(CANONICAL_SECTIONS.findIndex(s => s.id === 'about'))
    const reg = buildRegistry({ z: { feature: { settings: { id: 'about', title: 'About', Component: () => null } } }, help: { feature } })
    expect(reg.settings.map(s => s.id)).toEqual(['help', 'about'])
  })

  it('shows the support links at the bottom', async () => {
    render(<HelpSection />)
    const nav = await screen.findByRole('navigation', { name: 'Legal and support' })
    expect(nav).toHaveTextContent('Terms')
    expect(nav).toHaveTextContent('help@acira.example')
  })
})

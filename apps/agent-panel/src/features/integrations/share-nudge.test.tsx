// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// "Send this to ..." (next to a finished task's buttons) and the one-click Connect card. Nothing connects or sends by itself: the card only acts on a click,
// the share form only asks main to START an approval (it never sends), and both are wired into the registry slots they live in.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { RunEvent } from '@contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getRegistry } from '../../app/registry'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { CARD_EVENT_TYPES } from '../../run/WorkLog'
import { appStore } from '../../state/app'
import { NudgeCard } from './NudgeCard'
import { ShareAction } from './ShareAction'

let handlers: Record<string, (p: any) => unknown>
let invoke: ReturnType<typeof vi.fn>

beforeEach(() => {
  handlers = { 'shell.expand': () => ({ ok: true }) } // Settings opens in the browser's Settings page (98 D13)
  invoke = vi.fn(async (name: string, payload: unknown) => {
    const h = handlers[name]
    if (!h) throw new Error(`no handler ${name}`)
    return h(payload)
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(() => setIpcForTests(undefined))
const calls = (n: string, action?: string) => invoke.mock.calls.filter((c) => c[0] === n && (!action || (c[1] as { action?: string })?.action === action)).map((c) => c[1])

type Nudge = Extract<RunEvent, { type: 'integration.nudge' }>
const nudge = (over: Partial<Nudge> = {}): Nudge => ({ type: 'integration.nudge', runId: 'r1', chatId: 'c1', seq: 1, at: 1, appId: 'notion', name: 'Notion', action: 'connect_catalog', catalogId: 'notion', host: 'mcp.notion.com', section: 'connectors', ...over }) as Nudge
const card = (e: Nudge) => render(<NudgeCard event={e} chatId="c1" runId="r1" />)

describe('registry slots', () => {
  it('the card renders where raised cards render; the share button sits with the result actions', () => {
    const reg = getRegistry()
    expect(reg.eventRenderers['integration.nudge']).toBe(NudgeCard)
    expect(reg.resultActions).toContain(ShareAction)
    expect(CARD_EVENT_TYPES).toContain('integration.nudge')
  })
})

describe('one-click Connect card', () => {
  it('rendering connects nothing; it says what the click does and which address it opens', () => {
    card(nudge())
    expect(invoke).not.toHaveBeenCalled()
    expect(screen.getByText(/is not connected/)).toBeInTheDocument()
    expect(screen.getByText(/without signing in through the website/)).toBeInTheDocument()
    expect(screen.getByText(/sign-in page of mcp\.notion\.com/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Connect Notion' })).toBeInTheDocument()
  })

  it('a catalog app: the click adds it and confirms exactly the address shown by the connector, then opens its sign-in', async () => {
    handlers['connectors.add'] = () => ({ ok: true, connector: { id: 'c9', name: 'notion', commandLine: 'https://mcp.notion.com/mcp  [sign in: OAuth]' } })
    handlers['connectors.toggle'] = () => ({ ok: true, connector: { id: 'c9' } })
    card(nudge())
    fireEvent.click(screen.getByRole('button', { name: 'Connect Notion' }))
    await waitFor(() => expect(calls('connectors.toggle')).toHaveLength(1))
    expect(calls('connectors.add')).toEqual([{ catalogId: 'notion' }])
    expect(calls('connectors.toggle')).toEqual([{ id: 'c9', confirmCommandLine: 'https://mcp.notion.com/mcp  [sign in: OAuth]', oauth: 'connect' }])
    expect(await screen.findByText(/A tab opened so you can sign in to Notion/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Connect Notion' })).toBeNull()
  })

  it('a Google service: the click starts the sign-in for exactly that service', async () => {
    handlers['integrations.account'] = () => ({ ok: true, account: {} })
    card(nudge({ appId: 'google_calendar', name: 'Google Calendar', action: 'connect_account', provider: 'google', service: 'calendar', section: 'integrations', catalogId: undefined, host: undefined }))
    fireEvent.click(screen.getByRole('button', { name: 'Connect Google Calendar' }))
    await waitFor(() => expect(calls('integrations.account')).toHaveLength(1))
    expect(calls('integrations.account')[0]).toEqual({ action: 'connect', provider: 'google', services: ['calendar'] })
  })

  it('an app that needs a key opens the Settings section instead (no request, nothing connects)', () => {
    card(nudge({ appId: 'salesforce', name: 'Salesforce', action: 'open_settings', section: 'integrations', catalogId: undefined, host: undefined }))
    expect(screen.queryByText(/without signing in through the website/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Set up Salesforce' }))
    // 98 D13: the section opens on the browser's Settings › Acira Accounts page; nothing else is asked of main (nothing connects)
    expect(invoke.mock.calls).toEqual([['shell.expand', { openSettings: 'connectors' }]])
    expect(appStore.get().settingsSection).toBe('integrations')
  })

  it('a failure is shown plainly and Not now hides the card', async () => {
    handlers['connectors.add'] = () => ({ ok: false, code: 'invalid', message: 'Could not add that.' })
    const { container } = card(nudge())
    fireEvent.click(screen.getByRole('button', { name: 'Connect Notion' }))
    expect(await screen.findByText('Could not add that.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect(container.querySelector('[data-testid="nudge-card"]')).toBeNull()
  })
})

describe('Send this to ...', () => {
  const targets = [
    { id: 'gmail', name: 'Gmail', kind: 'email', evidence: true },
    { id: 'telegram', name: 'Telegram', kind: 'chat', evidence: true, note: 'Goes to you, in your paired chat.' },
  ]

  it('with nothing connected it says so and points to Integrations', async () => {
    handlers['integrations.share'] = () => ({ ok: true, targets: [], hasAnswer: true, defaultSubject: 'Report: x' })
    render(<ShareAction runId="r1" chatId="c1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Send this to...' }))
    expect(await screen.findByText('Connect Gmail, Outlook or a chat app first.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Connect an app' }))
    expect(appStore.get().settingsSection).toBe('integrations')
  })

  it('Gmail: needs recipients; the evidence file is off until ticked; Send only asks for approval and says so', async () => {
    handlers['integrations.share'] = (p) => (p.action === 'targets' ? { ok: true, targets, hasAnswer: true, defaultSubject: 'Report: flights' } : { ok: true, shareRunId: 'run_s', chatId: 'c1' })
    render(<ShareAction runId="r1" chatId="c1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Send this to...' }))
    const send = await screen.findByRole('button', { name: 'Send for approval' })
    expect(send).toBeDisabled()
    expect(screen.getByLabelText('Include the evidence file')).not.toBeChecked()
    expect(screen.getByText(/asks you to approve it in this chat first/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('To'), { target: { value: 'sam@example.com, kim@example.com' } })
    expect(screen.getByLabelText('Subject')).toHaveValue('Report: flights')
    fireEvent.click(screen.getByLabelText('Include the evidence file'))
    expect(send).toBeEnabled()
    fireEvent.click(send)
    await waitFor(() => expect(calls('integrations.share', 'send')).toHaveLength(1))
    expect(calls('integrations.share', 'send')[0]).toEqual({ action: 'send', runId: 'r1', target: 'gmail', to: ['sam@example.com', 'kim@example.com'], subject: 'Report: flights', includeEvidence: true })
    expect(await screen.findByText(/Asking you to approve the send to sam@example.com, kim@example.com/)).toBeInTheDocument()
  })

  it('a chat target has no recipient fields (it only ever reaches you) and shows its note', async () => {
    handlers['integrations.share'] = (p) => (p.action === 'targets' ? { ok: true, targets, hasAnswer: true, defaultSubject: 'x' } : { ok: true })
    render(<ShareAction runId="r1" chatId="c1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Send this to...' }))
    await screen.findByRole('button', { name: 'Send for approval' })
    fireEvent.click(screen.getByRole('button', { name: /^Send to:/ }))
    fireEvent.click(await screen.findByRole('option', { name: 'Telegram' }))
    expect(screen.queryByLabelText('To')).toBeNull()
    expect(screen.getByText('Goes to you, in your paired chat.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Send for approval' }))
    await waitFor(() => expect(calls('integrations.share', 'send')).toEqual([{ action: 'send', runId: 'r1', target: 'telegram' }]))
  })

  it('a refusal from main is shown and nothing claims to have been sent; a task without an answer cannot be sent', async () => {
    handlers['integrations.share'] = (p) => (p.action === 'targets' ? { ok: true, targets, hasAnswer: true, defaultSubject: 'x' } : { ok: false, code: 'invalid', message: 'One of those is not an e-mail address.' })
    render(<ShareAction runId="r1" chatId="c1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Send this to...' }))
    await screen.findByRole('button', { name: 'Send for approval' })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: 'oops' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send for approval' }))
    expect(await screen.findByText('One of those is not an e-mail address.')).toBeInTheDocument()
    expect(screen.queryByText(/Asking you to approve/)).toBeNull()
  })

  it('no answer: the form says so and Send stays disabled', async () => {
    handlers['integrations.share'] = () => ({ ok: true, targets, hasAnswer: false, defaultSubject: 'x' })
    render(<ShareAction runId="r1" chatId="c1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Send this to...' }))
    const form = await screen.findByTestId('share-form')
    expect(within(form).getByText('This task has no answer to send.')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('To'), { target: { value: 'sam@example.com' } })
    expect(within(form).getByRole('button', { name: 'Send for approval' })).toBeDisabled()
  })
})

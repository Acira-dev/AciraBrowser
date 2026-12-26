// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// INS4 (founder ruling 13 Dec 2026): before anything of the agent works the person signs in. On a build with an account service a signed-out person sees the sign-in step FIRST and nothing else
// (no composer, no connect-an-AI step, no onboarding) in the chat; every agent settings page shows it in place of its content, except the page that holds the account.
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, IpcError } from '../ipc/client'
import { appStore, defaultPrefs, patchPrefs } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { resetGateForTests, setGateSnapshot } from '../features/account/gate'
import { signInAskedStore } from '../features/account/TaskGateCards'
import { initialSnapshot, type AccountSnapshot } from '../features/account/model'
import { getRegistry, setRegistryForTests, type Registry } from '../app/registry'
import { SettingsSheet } from '../settings/SettingsSheet'
import { ChatView } from './ChatView'

vi.setConfig({ testTimeout: 60_000 })
const mock = vi.hoisted(() => ({ chat: { messages: [] as unknown[], status: 'ready', error: undefined as Error | undefined, errorAt: 0, submit: vi.fn(), retry: vi.fn(), clearError: vi.fn() } }))
vi.mock('./useAgentChat', async (importOriginal) => ({ ...(await importOriginal<typeof import('./useAgentChat')>()), useAgentChat: () => mock.chat }))

const CHAT = 'chat-first'
let account: AccountSnapshot
let configured = true
let signInError: IpcError | undefined
const signedIn = (): AccountSnapshot => { const b = initialSnapshot(); return { ...b, account: { ...b.account, signedIn: true, userId: 'u1', plan: 'free', status: 'none' }, fetchedAt: 1 } }
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

beforeEach(() => {
  account = initialSnapshot()
  configured = true
  signInError = undefined
  resetRunsForTests(); resetGateForTests(); signInAskedStore.set({ chats: {} })
  setIpcForTests({
    invoke: (async (name: string) => {
      if (name === 'account.signIn' && signInError) throw signInError
      return name === 'account.state' || name === 'account.refresh' ? account : name === 'account.info' ? { configured, authProviders: [], signInPending: false, captcha: false, legal: {}, offer: null, reporting: {} } : { ok: true }
    }) as never,
    onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never, onChunk: (() => () => undefined) as never,
  })
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined); appStore.set(s => ({ ...s, surfaceSection: undefined })) })

const chatState = (providers: unknown[]) => appStore.set(s => ({ ...s, chatId: CHAT, view: 'chat', surface: 'side', providers: providers as never, providersLoaded: true, settingsLoaded: true, tabs: [], prefs: { ...s.prefs, [CHAT]: { ...defaultPrefs(), draft: '' } } }))
const NO_MODEL: unknown[] = []
const A_MODEL = [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }]

describe('INS4: the chat', () => {
  it('signed out on a configured build with NO model: only the sign-in step (no connect-an-AI, no composer); a draft is kept; signing in continues where it would have started', async () => {
    chatState(NO_MODEL)
    patchPrefs(CHAT, { draft: 'Compare kettles' })
    render(<ChatView chatId={CHAT} />)
    await act(async () => { setGateSnapshot(account, true) })
    expect(screen.getByTestId('signin-first')).toBeInTheDocument()
    expect(screen.getByTestId('signin-gate')).toHaveTextContent("Sign in to Acira") // RULED 13 Dec 2026 (INS6): SIGNUP1 title (no full stop)
    expect(screen.queryByLabelText('Message to Acira')).toBeNull()
    expect(document.querySelector('[data-testid="connect-entry"], .ap-connect')).toBeNull()
    expect(appStore.get().prefs[CHAT]?.draft).toBe('Compare kettles')
    account = signedIn()
    await act(async () => { setGateSnapshot(account, true) })
    await flush()
    expect(screen.queryByTestId('signin-first')).toBeNull()
    expect(appStore.get().prefs[CHAT]?.draft).toBe('Compare kettles')
  })
  it('signed out with a model connected: the same, no composer', async () => {
    chatState(A_MODEL)
    render(<ChatView chatId={CHAT} />)
    await act(async () => { setGateSnapshot(account, true) })
    expect(screen.getByTestId('signin-first')).toBeInTheDocument()
    expect(screen.queryByLabelText('Message to Acira')).toBeNull()
  })
  it('signed in: the normal chat (composer, no sign-in step); a build with no account service: unchanged too', async () => {
    chatState(A_MODEL)
    account = signedIn()
    render(<ChatView chatId={CHAT} />)
    await act(async () => { setGateSnapshot(account, true) })
    await flush()
    expect(screen.queryByTestId('signin-first')).toBeNull()
    expect(screen.getByLabelText('Message to Acira')).toBeInTheDocument()
    account = initialSnapshot(); configured = false
    await act(async () => { setGateSnapshot(account, false) })
    await flush()
    expect(screen.queryByTestId('signin-first')).toBeNull()
    expect(screen.getByLabelText('Message to Acira')).toBeInTheDocument()
  })
  it('an e-mail with no Acira account: the same step says to create one in the browser first', async () => {
    chatState(A_MODEL)
    signInError = new IpcError('There is no Acira account with this e-mail address. Create your Acira account first in the browser\'s Settings, under Account, then sign in here with the same e-mail.', 'NO_ACCOUNT')
    render(<ChatView chatId={CHAT} />)
    await act(async () => { setGateSnapshot(account, true) })
    const input = await screen.findByLabelText('Email')
    const { fireEvent } = await import('@testing-library/react')
    fireEvent.change(input, { target: { value: 'a@b.co' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'plum-kettle-lantern-92' } }) // RULED 13 Dec 2026 (INS5): password sign-in
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('no Acira account with this e-mail')
    expect(screen.getByTestId('signin-gate')).toHaveTextContent('created in the browser, not here')
  })
})

describe('INS4: agent settings pages (one shared wrapper)', () => {
  const reg = (): Registry => ({ settings: ['vault', 'model', 'agents', 'plan'].map(id => ({ id, title: id, description: `${id} lede`, Component: () => <p>{id} rows</p> })), eventRenderers: {}, resultActions: [], approvalExtras: [], composerChips: [] } as unknown as Registry)
  it('signed out on a configured build: a page other than Account shows the sign-in step in place of its rows; the Account page keeps only its account section', async () => {
    setRegistryForTests(reg())
    appStore.set(s => ({ ...s, surfaceSection: 'vault' }))
    const { unmount } = render(<SettingsSheet embedded />)
    await act(async () => { setGateSnapshot(account, true) })
    expect(screen.getByTestId('signin-first')).toBeInTheDocument()
    expect(screen.queryByText('vault rows')).toBeNull()
    unmount()
    appStore.set(s => ({ ...s, surfaceSection: 'model' }))
    render(<SettingsSheet embedded />)
    await act(async () => { setGateSnapshot(account, true) })
    expect(screen.getByText('plan rows')).toBeInTheDocument()
    expect(screen.queryByText('model rows')).toBeNull()
    expect(screen.queryByText('agents rows')).toBeNull()
    expect(screen.queryByTestId('signin-first')).toBeNull()
  })
  it('signed in, or no account service: every page draws as before', async () => {
    setRegistryForTests(reg())
    appStore.set(s => ({ ...s, surfaceSection: 'vault' }))
    account = signedIn()
    render(<SettingsSheet embedded />)
    await act(async () => { setGateSnapshot(account, true) })
    await flush()
    expect(screen.getByText('vault rows')).toBeInTheDocument()
    account = initialSnapshot(); configured = false
    await act(async () => { setGateSnapshot(account, false) })
    await flush()
    expect(screen.getByText('vault rows')).toBeInTheDocument()
    expect(getRegistry().settings.length).toBeGreaterThan(0)
  })
})

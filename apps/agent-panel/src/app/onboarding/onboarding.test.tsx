// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The panel's first run on the scripted backend: ONE step, connect a model (the browser's own first run already welcomed the
// person and offered the import), then the chat; a New Tab task sent before a model was connected runs as soon as one is.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createMockBridge, type MockBridge } from '../../ipc/mock'
import { setIpcForTests } from '../../ipc/client'
import { appStore, defaultPrefs, newChatId } from '../../state/app'
import { guideStore, resetGuideForTests } from '../../state/guide'
import { resetRunsForTests } from '../../state/runs'
import { App } from '../App'
import { buildRegistry, setRegistryForTests, type StarterGalleryProps } from '../registry'

let bridge: MockBridge
const sends = () => bridge.calls.filter(c => c.channel === 'acira-agent:send').map(c => c.payload as Record<string, unknown>)

function ImportStub() { return <p>Import stub: bookmarks, history, passwords</p> }
function AccountStub({ onConnected }: { onConnected: () => void }) {
  return <button type="button" onClick={async () => { await bridge.invoke('acira-agent:providers.save', { kind: 'anthropic', model: 'acira-pro', label: 'Acira Pro' }); onConnected() }}>Sign in (stub)</button>
}
function GalleryStub({ onStart, limit }: StarterGalleryProps) {
  return (
    <div data-testid="gallery" data-limit={limit}>
      <button type="button" onClick={() => onStart({ prompt: 'Weekly price check', skillId: 'sk1', title: 'Price check' })}>Price check skill</button>
    </div>
  )
}

async function boot(opts: { providers?: boolean; done?: boolean; features?: Parameters<typeof buildRegistry>[0] } = {}) {
  localStorage.clear()
  bridge = createMockBridge({ speed: 25, providers: opts.providers ? [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] : [] })
  window.aciraAgent = bridge
  setIpcForTests(undefined)
  resetRunsForTests()
  resetGuideForTests(!!opts.done)
  setRegistryForTests(buildRegistry(opts.features ?? { ui: { feature: { firstRun: ImportStub } } }))
  const id = newChatId()
  appStore.set(s => ({ ...s, chatId: id, view: 'chat', prefs: { [id]: defaultPrefs() }, providers: [], providersLoaded: false, settingsLoaded: false, localFound: [], settings: {} }))
  return render(<App />)
}

/** R101 D2: the empty panel is the Connect entry; a way opens its own view; a connected AI shows its line and a Done button, and only then the chat comes. */
async function connectWithKey() {
  fireEvent.click(await screen.findByRole('button', { name: 'Connect' }))
  fireEvent.click(await screen.findByRole('button', { name: /^API key/ }))
  fireEvent.click(await screen.findByRole('button', { name: /^Anthropic/ }))
  fireEvent.change(await screen.findByLabelText('API key'), { target: { value: 'sk-ant-test-key-1234' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Connect' })) })
  // a task waiting from the New Tab starts the moment an AI is connected (CH-1) and takes the panel with it; otherwise the connected line waits for Done
  const done = await screen.findByRole('button', { name: 'Done' }, { timeout: 4000 }).catch(() => null)
  if (done) fireEvent.click(done)
}

afterEach(async () => { await bridge.invoke('acira-agent:stopAll'); setRegistryForTests(undefined) })
afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })
beforeEach(() => { guideStore.set({ done: false, seen: [] }) })

describe('first run: connect a model, nothing else', () => {
  it('with no model the panel shows only the connect step: no second welcome, the composer waits', async () => {
    await boot()
    expect(await screen.findByText('Connect your AI to start')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Welcome to Acira' })).toBeNull()
    expect(screen.queryByText('Acira does the browsing for you')).toBeNull()
    expect(screen.queryByLabelText('Message to Acira')).toBeNull() // no AI, no composer
  })

  it('connecting with your own key goes straight to the chat: no import step, no Try one step', async () => {
    await boot()
    expect(screen.queryByText('Use your Acira account')).toBeNull() // no account feature registered
    await connectWithKey()
    expect(await screen.findByText(/What should I take care of\?/)).toBeInTheDocument()
    expect(screen.queryByText('Bring your browser data (optional)')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Try one' })).toBeNull()
    expect(screen.getByLabelText('Message to Acira')).not.toBeDisabled()
    expect(sends()).toHaveLength(0) // nothing starts by itself
  }, 30000)

  it('the ways are one press away: plan, key, coding agent, local model, other server', async () => {
    await boot()
    fireEvent.click(await screen.findByRole('button', { name: 'Connect' }))
    for (const way of [/^Sign in with a plan/, /^API key/, /^Coding agent/, /^Local model/, /^Other server/]) expect(await screen.findByRole('button', { name: way })).toBeInTheDocument()
  })

  it('a returning user with a model gets the chat at once; ready-made tasks are reached with /', async () => {
    await boot({ providers: true, features: { skills: { feature: { starterGallery: GalleryStub } } } })
    expect(await screen.findByText(/What should I take care of\?/)).toBeInTheDocument()
    expect(screen.queryByText('Connect your AI to start')).toBeNull()
    // 90 §1: the empty chat has no gallery cards
    expect(screen.queryByTestId('gallery')).toBeNull()
    // R101 W9: nothing above the question and no hint inside the empty state (the one hint line is under the composer, in the dock, and shows when ready-made tasks exist: chat/emptyState.test.ts)
    expect(document.querySelector('.ap-empty__hint, .ap-empty__mark')).toBeNull()
  })

  it('without a gallery the empty chat keeps the page-aware starters (they fill the draft)', async () => {
    await boot({ providers: true })
    // the mock shell's page is a mailbox (mail.example.com, Inbox): the starters fit it (premium pass, pageKind)
    fireEvent.click(await screen.findByText('Triage my unread email'))
    expect((screen.getByLabelText('Message to Acira') as HTMLTextAreaElement).value).toBe('Triage my unread email')
  })

  it('someone who already finished onboarding and has no model goes straight to Connect AI', async () => {
    await boot({ done: true })
    expect(await screen.findByText('Connect your AI to start')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Welcome to Acira' })).toBeNull()
  })
})

describe('a New Tab task typed before any model was connected', () => {
  it('waits in the box while the panel shows the connect step, then runs as soon as a model is connected', async () => {
    await boot()
    await screen.findByText('Connect your AI to start')
    act(() => bridge.emitShell({ type: 'draft', text: 'Catch up on the news on Hacker News', reason: 'no-model' }))
    expect(await screen.findByText('Connect your AI to start')).toBeInTheDocument() // the same single step, no welcome
    expect(sends()).toHaveLength(0)
    await connectWithKey()
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(sends()[0]).toMatchObject({ text: 'Catch up on the news on Hacker News', posture: 'ask_first' })
    expect(await screen.findByText(/Cheapest is/, {}, { timeout: 8000 })).toBeInTheDocument() // the run streams its answer
    expect(guideStore.get().done).toBe(true)
  }, 25000)
})

describe("G’s ready-made tasks (emptyState slot)", () => {
  function ReadyStub({ chatId }: { chatId: string }) {
    return <button type="button" onClick={() => void bridge.invoke('acira-agent:send', { chatId, text: 'Ready-made task', posture: 'ask_first' })}>Ready-made stub: Inbox triage</button>
  }
  const features = { skills: { feature: { emptyState: ReadyStub } }, ui: { feature: { firstRun: ImportStub } } }

  it('renders under the page-aware starters of a new chat; generic starters give way', async () => {
    await boot({ providers: true, features })
    expect(await screen.findByText('Triage my unread email')).toBeInTheDocument() // a page is open in the mock shell (a mailbox: the starters fit it)
    expect(screen.queryByText('Ready-made stub: Inbox triage')).toBeNull() // 90 §1: no ready-made cards in the empty chat
    expect(screen.queryByText('Find the best-reviewed laptop under $1,000')).toBeNull()
  })
})

describe('after the agent-first first run of the browser', () => {
  it('a way of connecting chosen there (or none, when it was skipped) never brings a second welcome', async () => {
    await boot()
    expect(await screen.findByText('Connect your AI to start')).toBeInTheDocument()
    act(() => appStore.set(s => ({ ...s, settings: { ...s.settings, agentSetupChoice: 'key' } })))
    expect(screen.queryByText('Acira does the browsing for you')).toBeNull()
    expect(screen.getAllByRole('button', { name: /connect/i }).length).toBeGreaterThan(0)
  })
})

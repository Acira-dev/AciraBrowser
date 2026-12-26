// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// RP-2: recording is opt-in. The first-run card asks once, the answer is stored (either answer), the Settings section edits the sites that are never recorded.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { appStore, loadSettings } from '../../state/app'
import { cleanSites, PrivacySection } from './PrivacySection'
import { chooseRecording, declineRecording, RECORDING_ASK_AGAIN_MS, RecordingChoice, recordingUndecided, refreshRecordingAnswer } from './RecordingChoice'

let invoke: ReturnType<typeof vi.fn>
const install = (impl: (name: string, payload?: any) => unknown = () => ({ ok: true })) => {
  invoke = vi.fn(async (name: string, payload?: any) => impl(name, payload))
  setIpcForTests({ invoke: invoke as never })
}
beforeEach(() => { install(); appStore.set(s => ({ ...s, settings: {}, settingsLoaded: true, toast: undefined })) })
afterEach(() => setIpcForTests(undefined))

describe('first-run recording question', () => {
  it('is asked only when the person has not answered, settings are loaded and a model is connected', async () => {
    expect(recordingUndecided({}, true)).toBe(true)
    expect(recordingUndecided({}, false)).toBe(false)
    expect(recordingUndecided({ recordingEnabled: false }, true)).toBe(false)
    expect(recordingUndecided({ recordingEnabled: true }, true)).toBe(false)
    const { container, rerender } = render(<RecordingChoice noModel />)
    expect(container).toBeEmptyDOMElement()
    rerender(<RecordingChoice noModel={false} />)
    const card = await screen.findByTestId('recording-choice') // after the stored answer was read once (R101 final)
    expect(card).toHaveTextContent('Keep a record of what the agent does, so you can watch it again?')
    expect(card).toHaveTextContent('It stays on this computer. Passwords and cards are blurred.') // R101 W-UX: one calm line
  })

  // A2-25 (the design audit of 25 Dec): the question was a bare <h3> with no rule, so it was the browser's own heading (1.17 em, bold: 17.55/22/700 on the card's 15/22), over a note in 15/22,
  // while every other card has a title of 14/19 600 over lines of 13/18. It is a card like the others.
  it('A2-25: its question is the house\'s card title and its note the house\'s line, not the browser\'s own heading over a larger type', async () => {
    render(<RecordingChoice noModel={false} />)
    const card = await screen.findByTestId('recording-choice'), title = card.querySelector('h3')!
    expect(title.className).toBe('au-ask__title')
    const bare = (file: string): string => readFileSync(join(__dirname, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(bare('../../../../../src/features/agent-ui/parts.css')).toContain('.au-ask__title { margin: 0; font: 600 14px/19px var(--font-ui);')
    expect(/\n\.ap-recchoice \{([^}]*)\}/.exec(bare('replay.css'))?.[1]).toContain('font: 400 13px/18px var(--font-ui);')
  })

  it('W-GLIDE (e): a card that was read as still open a moment ago is there in the FIRST render of the next mount (a new chat mounts a new dock); it was a frame late and moved the composer', async () => {
    const first = render(<RecordingChoice noModel={false} />)
    await screen.findByTestId('recording-choice')
    first.unmount()
    const second = render(<RecordingChoice noModel={false} />)
    expect(screen.getByTestId('recording-choice')).toBeInTheDocument() // synchronously: no waiting for the read
    second.unmount()
  })

  it('DSNB3 09: right after sign-in (a fresh mount, nothing confirmed): the card\'s place is reserved in the FIRST render (hidden, inert, out of the accessibility tree), then it shows in place: the greeting never jumps', async () => {
    render(<RecordingChoice noModel />).unmount() // nothing asked yet: forgets any earlier confirmation
    const view = render(<RecordingChoice noModel={false} />)
    const hold = view.container.querySelector('[data-testid="recording-choice-hold"]') as HTMLElement // synchronously: the first render
    expect(hold).not.toBeNull()
    expect(hold.style.visibility).toBe('hidden')
    expect(hold.hasAttribute('inert')).toBe(true)
    expect(hold.getAttribute('aria-hidden')).toBe('true')
    expect(hold.hasAttribute('aria-label')).toBe(false)
    expect(screen.queryByTestId('recording-choice')).toBeNull()
    const card = await screen.findByTestId('recording-choice') // the read says the question is still open
    expect(card).toBe(hold) // the same element, in the same place: nothing around it moved
    expect(card.style.visibility).toBe('')
    expect(card.hasAttribute('inert')).toBe(false)
    expect(card.hasAttribute('aria-hidden')).toBe(false)
    view.unmount()
  })

  it('[Keep a record] stores true (effective at once) and the card goes away', async () => {
    render(<RecordingChoice noModel={false} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Keep a record' }))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'recordingEnabled', value: true }))
    await waitFor(() => expect(screen.queryByTestId('recording-choice')).toBeNull())
    expect(appStore.get().settings.recordingEnabled).toBe(true)
    expect(appStore.get().toast).toBeUndefined() // 90 §1: no toast over the composer; the empty chat says it once
  })

  it('the first [Not now] asks again in a week: recording stays off, the card goes away now and comes back once the week is over', async () => {
    render(<RecordingChoice noModel={false} />)
    fireEvent.click(await screen.findByRole('button', { name: /^Not now, ask me again in a week/ }))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'recordingPromptDeclines', value: 1 }))
    const snooze = invoke.mock.calls.find((c) => c[0] === 'settings.set' && c[1]?.key === 'recordingPromptSnoozeUntil')![1].value as number
    expect(snooze - Date.now()).toBeGreaterThan(RECORDING_ASK_AGAIN_MS - 5000)
    expect(snooze - Date.now()).toBeLessThanOrEqual(RECORDING_ASK_AGAIN_MS)
    expect(invoke.mock.calls.some((c) => c[0] === 'settings.set' && c[1]?.key === 'recordingEnabled')).toBe(false) // not decided: nothing says "off" yet
    await waitFor(() => expect(screen.queryByTestId('recording-choice')).toBeNull())
    expect(appStore.get().toast?.text).toMatch(/asked once more in a week/)
    // inside the week: not shown; after it: shown again
    expect(recordingUndecided(appStore.get().settings, true, Date.now() + RECORDING_ASK_AGAIN_MS - 60_000)).toBe(false)
    expect(recordingUndecided(appStore.get().settings, true, Date.now() + RECORDING_ASK_AGAIN_MS + 60_000)).toBe(true)
  })

  it('the second [Not now] is final: recording off, never asked again, Settings still works', async () => {
    appStore.set(s => ({ ...s, settings: { recordingPromptDeclines: 1, recordingPromptSnoozeUntil: Date.now() - 1000 } }))
    render(<RecordingChoice noModel={false} />)
    expect(await screen.findByTestId('recording-choice')).toBeTruthy() // the week is over
    fireEvent.click(await screen.findByRole('button', { name: /^Not now, and do not ask again/ }))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'recordingEnabled', value: false }))
    expect(appStore.get().settings.recordingPromptDeclines).toBe(2)
    await waitFor(() => expect(screen.queryByTestId('recording-choice')).toBeNull())
    expect(appStore.get().toast?.text).toMatch(/won’t be recorded/)
    expect(recordingUndecided(appStore.get().settings, true, Date.now() + 365 * 24 * 3600 * 1000)).toBe(false)
  })

  it('R101 final (QA P1 #5): a view that still held "undecided" asks no more once the stored answer says it was snoozed or answered elsewhere', async () => {
    const stored: Record<string, unknown> = { recordingPromptDeclines: 1, recordingPromptSnoozeUntil: Date.now() + RECORDING_ASK_AGAIN_MS - 60_000 }
    install((name, payload) => (name === 'settings.get' ? stored[payload.key] ?? null : { ok: true }))
    render(<RecordingChoice noModel={false} />) // this view's copy of the settings is empty ...
    expect(screen.queryByTestId('recording-choice')).toBeNull() // ... and the question is not drawn before the stored answer was read (a card drawn and taken back was "it came back")
    await waitFor(() => expect(appStore.get().settings.recordingPromptSnoozeUntil).toBe(stored.recordingPromptSnoozeUntil))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(screen.queryByTestId('recording-choice')).toBeNull() // and it never appeared
    expect(invoke.mock.calls.some((c) => c[0] === 'settings.set')).toBe(false) // reading only
  })

  it('an answer given elsewhere (recording on, or off for good) also takes the question away; with nothing stored it stays', async () => {
    install((name, payload) => (name === 'settings.get' ? (payload.key === 'recordingEnabled' ? false : null) : { ok: true }))
    const first = render(<RecordingChoice noModel={false} />)
    await waitFor(() => expect(screen.queryByTestId('recording-choice')).toBeNull())
    first.unmount()
    appStore.set(s => ({ ...s, settings: {} }))
    install(() => null)
    render(<RecordingChoice noModel={false} />)
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(screen.getByTestId('recording-choice')).toBeTruthy()
  })

  it('refreshRecordingAnswer says whether it changed anything, and a stored answer that cannot be read changes nothing', async () => {
    install(() => { throw new Error('offline') })
    expect(await refreshRecordingAnswer()).toBe(false)
    install((name, payload) => (name === 'settings.get' && payload.key === 'recordingEnabled' ? true : null))
    expect(await refreshRecordingAnswer()).toBe(true)
    expect(await refreshRecordingAnswer()).toBe(false)
  })

  it('declineRecording on its own: later, then never; a failed save reports false', async () => {
    expect(await declineRecording({}, 1000)).toBe('later')
    expect(await declineRecording({ recordingPromptDeclines: 1 }, 1000)).toBe('never')
    install(() => { throw new Error('no') })
    expect(await declineRecording({}, 1000)).toBe(false)
  })

  it('a failed save keeps the card and says so', async () => {
    install(() => { throw new Error('no') })
    expect(await chooseRecording(true)).toBe(false)
    expect(appStore.get().settings.recordingEnabled).toBeUndefined()
    expect(appStore.get().toast?.text).toMatch(/Couldn’t save/)
  })
})

// R101 final (QA P1 #5): "Keep a record?" came back after "Not now". The stored settings of the profile are the one truth (the agent store: tests/agent-shell/recording-answer.test.cjs keeps them across a
// relaunch); every agent view only holds a copy, so each way a view comes to exist or to be told is pinned here: a side panel, a chat page that was already open, a new window, a second profile's window,
// a relaunch of the app, another view answering while this one is open.
describe('one stored answer, every view follows it', () => {
  const backend = () => {
    const stored: Record<string, unknown> = {}
    install((name, payload) => (name === 'settings.get' ? stored[payload.key] ?? null : name === 'settings.set' ? ((stored[payload.key] = payload.value), { ok: true }) : { ok: true }))
    return stored
  }
  const emptyView = (loaded = true) => appStore.set(s => ({ ...s, settings: {}, settingsLoaded: loaded }))

  it('answered in the side panel; a chat page that was already open (its copy of the settings is from before) never draws the card on its next ask', async () => {
    const stored = backend()
    const side = render(<RecordingChoice noModel={false} />)
    fireEvent.click(await screen.findByRole('button', { name: /^Not now, ask me again in a week/ }))
    await waitFor(() => expect(typeof stored.recordingPromptSnoozeUntil).toBe('number'))
    side.unmount()
    emptyView() // the chat page's copy: nothing answered
    const { container } = render(<RecordingChoice noModel={false} />)
    // RULED 14 Dec 2026 (the team, DSNB3 09): the space is reserved from the first paint while the stored answer is read: the card is laid out but hidden and inert, never shown; it goes away when the read says it was answered
    expect(screen.queryByTestId('recording-choice')).toBeNull()
    expect(container.querySelector('[data-testid="recording-choice-hold"]')).toHaveAttribute('aria-hidden', 'true')
    await waitFor(() => expect(appStore.get().settings.recordingPromptSnoozeUntil).toBe(stored.recordingPromptSnoozeUntil))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(container).toBeEmptyDOMElement()
  })

  it('a new window, or the window of a second profile, loads the stored answer with its settings: no card, and nothing is written', async () => {
    const stored = backend()
    stored.recordingPromptDeclines = 1
    stored.recordingPromptSnoozeUntil = Date.now() + RECORDING_ASK_AGAIN_MS - 1000
    emptyView(false)
    await loadSettings()
    expect(appStore.get().settings.recordingPromptSnoozeUntil).toBe(stored.recordingPromptSnoozeUntil)
    const { container } = render(<RecordingChoice noModel={false} />)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(container).toBeEmptyDOMElement()
    expect(invoke.mock.calls.some((c) => c[0] === 'settings.set')).toBe(false)
  })

  it('a relaunch (a new view, nothing in memory, the stored settings of the same profile): quiet inside the week, asked once after it, never after the second Not now', async () => {
    const stored = backend()
    stored.recordingPromptDeclines = 1
    stored.recordingPromptSnoozeUntil = Date.now() + RECORDING_ASK_AGAIN_MS - 60_000
    emptyView(false)
    await loadSettings()
    expect(recordingUndecided(appStore.get().settings, true)).toBe(false) // inside the week
    expect(recordingUndecided(appStore.get().settings, true, Date.now() + RECORDING_ASK_AGAIN_MS)).toBe(true) // the one more ask, once the week is over
    // the second Not now is final
    stored.recordingPromptDeclines = 2
    stored.recordingEnabled = false
    emptyView(false)
    await loadSettings()
    expect(recordingUndecided(appStore.get().settings, true, Date.now() + 5 * 365 * 24 * 3600 * 1000)).toBe(false)
  })

  it('another view answering while this one is open takes the card away at once (the channel the views share), not only when the question next comes up', async () => {
    const stored = backend()
    render(<RecordingChoice noModel={false} />)
    expect(await screen.findByTestId('recording-choice')).toBeTruthy()
    const otherView = new BroadcastChannel('acira-recording-answer')
    stored.recordingEnabled = true // what the other view saved
    otherView.postMessage({ type: 'recording-answer' })
    await waitFor(() => expect(screen.queryByTestId('recording-choice')).toBeNull())
    expect(appStore.get().settings.recordingEnabled).toBe(true)
    otherView.close()
  })

  it('this view tells the others when it answers', async () => {
    backend()
    const otherView = new BroadcastChannel('acira-recording-answer')
    const heard: unknown[] = []
    otherView.addEventListener('message', (e) => heard.push((e as MessageEvent).data))
    render(<RecordingChoice noModel={false} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Keep a record' }))
    await waitFor(() => expect(heard.length).toBeGreaterThan(0))
    otherView.close()
  })
})

describe('sites the person adds to the protected list', () => {
  it('cleans what the person typed to hosts', () => {
    expect(cleanSites('https://www.MyBank.example/login\n*.clinic.example, mail.example:8080 junk!here')).toEqual(['mybank.example', 'clinic.example', 'mail.example'])
    expect(cleanSites('')).toEqual([])
  })

  it('the hint says it is an example, so it does not read as a site that is already protected', async () => {
    install((name) => (name === 'settings.get' ? { recordingEnabled: true, recordingExcludedSites: [] } : name === 'recordings.usage' ? { frames: 0, bytes: 0, runs: 0 } : {}))
    render(<PrivacySection />)
    const box = (await screen.findByLabelText(/protect these sites/i)) as HTMLTextAreaElement
    expect(box.placeholder).toBe('For example: mybank.example, clinic.example')
    expect(box.value).toBe('')
  })

  it('Settings saves the list on leaving the box, and shows what was saved', async () => {
    install((name) => (name === 'settings.get' ? { recordingEnabled: true, recordingExcludedSites: ['mybank.example'] } : name === 'recordings.usage' ? { frames: 0, bytes: 0, runs: 0 } : { ok: true }))
    render(<PrivacySection />)
    const box = (await screen.findByLabelText(/protect these sites/i)) as HTMLTextAreaElement
    await waitFor(() => expect(box.value).toBe('mybank.example'))
    fireEvent.change(box, { target: { value: 'mybank.example\nhttps://clinic.example/portal' } })
    fireEvent.blur(box)
    expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'recordingExcludedSites', value: ['mybank.example', 'clinic.example'] })
  })
})

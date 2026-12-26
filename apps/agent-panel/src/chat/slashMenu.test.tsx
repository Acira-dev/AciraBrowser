// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The composer's "/" menu: My skills, then ready-made tasks; a ready-made task opens G's form instead of tagging the composer.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { App } from '../app/App'
import { buildRegistry, setRegistryForTests, type SkillRunFormSlotProps } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { appStore, defaultPrefs, newChatId } from '../state/app'
import { guideStore } from '../state/guide'
import { resetRunsForTests } from '../state/runs'

let bridge: MockBridge
function FormStub({ card, chatId, mode, onDone, onClose }: SkillRunFormSlotProps) {
  return (
    <div data-testid="run-form" data-chat={chatId} data-mode={mode}>
      <p>{card.title}</p>
      <button type="button" onClick={() => onDone?.(`Started ${card.title}.`)}>Run it</button>
      <button type="button" onClick={onClose}>Cancel</button>
    </div>
  )
}

async function boot(features: Parameters<typeof buildRegistry>[0]) {
  localStorage.clear()
  bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true }] })
  window.aciraAgent = bridge
  setIpcForTests(undefined)
  resetRunsForTests()
  guideStore.set({ done: true, seen: [] })
  setRegistryForTests(buildRegistry(features))
  const id = newChatId()
  appStore.set(s => ({ ...s, chatId: id, view: 'chat', prefs: { [id]: defaultPrefs() }, providersLoaded: false, settingsLoaded: false, settings: {} }))
  render(<App />)
  await screen.findByText(/What should I take care of\?/)
  return id
}
afterEach(() => setRegistryForTests(undefined))
afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })

describe('composer "/" menu with ready-made tasks', () => {
  it('lists them (labelled ready-made) and opens the form for this chat on pick, without tagging the composer', async () => {
    const chatId = await boot({ g: { feature: {}, SkillRunForm: FormStub } })
    const box = screen.getByLabelText('Message to Acira') as HTMLTextAreaElement
    await waitFor(() => expect(bridge.calls.some(c => c.channel === 'acira-agent:skills.list' && (c.payload as { library?: boolean } | undefined)?.library)).toBe(true))
    await act(async () => { await Promise.resolve() })
    fireEvent.change(box, { target: { value: '/', selectionStart: 1 } })
    const menu = await screen.findByRole('listbox', { name: 'Skills' })
    expect(menu).toHaveTextContent('Inbox triage')
    expect(menu).toHaveTextContent('Ready-made · Sort my inbox and flag what needs me')
    fireEvent.keyDown(box, { key: 'Enter' })
    const form = await screen.findByTestId('run-form')
    expect(form).toHaveAttribute('data-chat', chatId)
    expect(form).toHaveAttribute('data-mode', 'run')
    expect(box.value).toBe('') // the "/" is gone
    expect(screen.queryByText(/^Skill:/)).toBeNull() // not a skill tag
    fireEvent.click(screen.getByText('Run it'))
    expect(screen.queryByTestId('run-form')).toBeNull()
    expect(await screen.findByText('Started Inbox triage.')).toBeInTheDocument() // plain-words confirmation as a toast
  })

  it('without the form component the ready-made tasks are not offered', async () => {
    await boot({})
    const box = screen.getByLabelText('Message to Acira')
    await act(async () => { await new Promise(r => setTimeout(r, 50)) })
    fireEvent.change(box, { target: { value: '/', selectionStart: 1 } })
    expect(screen.queryByRole('listbox', { name: 'Skills' })).toBeNull()
    expect(bridge.calls.some(c => (c.payload as { library?: boolean } | undefined)?.library)).toBe(false)
  })
})

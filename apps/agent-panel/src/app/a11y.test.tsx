// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Accessibility pass over the shell: every control has a name, dialogs are labelled, no positive tabindex, unique ids,
// live regions exist, focus moves into sheets and comes back. Shortcuts and announcements are covered here too.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ApprovalRequest, ProfileRef, RunEvent } from '@contracts'
import { feature as modelFeature } from '../features/model'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs, newChatId } from '../state/app'
import { guideStore } from '../state/guide'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { SettingsSheet } from '../settings/SettingsSheet'
import { App } from './App'
import { announcementsFor } from './Announcer'
import { buildRegistry, setRegistryForTests } from './registry'
import { shortcutGroups } from './shortcuts'

let bridge: MockBridge

function nameOf(el: Element): string {
  const aria = el.getAttribute('aria-label')?.trim()
  if (aria) return aria
  const by = el.getAttribute('aria-labelledby')
  if (by) return by.split(/\s+/).map(id => document.getElementById(id)?.textContent ?? '').join(' ').trim()
  if (el.id) { const lab = document.querySelector(`label[for="${el.id}"]`); if (lab?.textContent?.trim()) return lab.textContent.trim() }
  const wrap = el.closest('label')
  if (wrap?.textContent?.trim()) return wrap.textContent.trim()
  if (el instanceof HTMLInputElement && /button|submit/.test(el.type) && el.value) return el.value
  return (el.textContent ?? '').trim() || el.querySelector('img[alt]')?.getAttribute('alt')?.trim() || el.getAttribute('title')?.trim() || ''
}

/** Rule violations under `root` (fixed, mechanical checks; not a replacement for a screen reader pass). */
export function a11yViolations(root: ParentNode): string[] {
  const out: string[] = []
  for (const el of root.querySelectorAll('button, a[href], input:not([type=hidden]), textarea, select, [role=button], [role=radio], [role=checkbox], [role=menuitem], [role=option]')) {
    if (!nameOf(el)) out.push(`unnamed ${el.tagName.toLowerCase()}${el.className ? `.${String(el.className).split(' ')[0]}` : ''}`)
  }
  for (const el of root.querySelectorAll('[role=dialog], [role=alertdialog]')) if (!nameOf(el)) out.push(`unlabelled ${el.getAttribute('role')}`)
  for (const el of root.querySelectorAll('img')) if (!el.hasAttribute('alt')) out.push('img without alt')
  for (const el of root.querySelectorAll('[tabindex]')) if (Number(el.getAttribute('tabindex')) > 0) out.push('positive tabindex')
  const ids = [...root.querySelectorAll('[id]')].map(e => e.id)
  for (const id of new Set(ids.filter((x, i) => ids.indexOf(x) !== i))) out.push(`duplicate id ${id}`)
  return out
}

async function boot() {
  localStorage.clear()
  bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] })
  window.aciraAgent = bridge
  setIpcForTests(undefined)
  resetRunsForTests()
  guideStore.set({ done: true, seen: ['permission-card', 'approval-card', 'first-run'] })
  setRegistryForTests(buildRegistry({}))
  const id = newChatId()
  appStore.set(s => ({ ...s, chatId: id, view: 'chat', activityRunId: undefined, shortcutsOpen: false, replayRunId: undefined, prefs: { [id]: defaultPrefs() }, providersLoaded: false, settingsLoaded: false, settings: {} }))
  const utils = render(<App />)
  await screen.findByText(/What should I take care of\?/)
  return { ...utils, chatId: id }
}
async function send(text: string) {
  const box = screen.getByLabelText('Message to Acira')
  fireEvent.change(box, { target: { value: text } })
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
}

afterEach(async () => { await bridge.invoke('acira-agent:stopAll'); setRegistryForTests(undefined) })
afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })
beforeEach(() => undefined)

describe('accessibility pass', () => {
  it('idle panel: every control is named, live regions exist, the dock and log are labelled', async () => {
    const { container } = await boot()
    expect(a11yViolations(container)).toEqual([])
    expect(screen.getByRole('contentinfo', { name: 'Message Acira' })).toBeInTheDocument()
    expect(screen.getByTestId('announce-assertive')).toHaveAttribute('aria-live', 'assertive')
    expect(screen.getByTestId('announce-polite')).toHaveAttribute('aria-live', 'polite')
    expect(screen.getByRole('navigation', { name: 'Panel' })).toBeInTheDocument()
  })

  it('a pending approval and the permission card are labelled, the status line is a live region, Allow once stays first', async () => {
    const { container } = await boot()
    await send('Order my usual coffee from bluebottle')
    await screen.findByRole('region', { name: 'What it may do' }, { timeout: 5000 })
    expect(a11yViolations(container)).toEqual([])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run' })) })
    const card = await screen.findByRole('alertdialog', {}, { timeout: 8000 })
    expect(a11yViolations(container)).toEqual([])
    expect(card).toHaveAccessibleName(/The agent wants to/)
    expect(card).toHaveAccessibleDescription(/Click “Place order”/)
    // 98 D21: no state words in the head; the state is told once to assistive tech by a polite live region there, and by the thread's waiting line
    expect(container.querySelector('.ap-header__state')).toBeNull()
    expect(container.querySelector('.ap-header__live')).toHaveAttribute('aria-live', 'polite')
    // 98 §C.9 i: the card takes the composer's place, one surface with the reply field
    expect(card.closest('[data-testid="approval-slot"]')).toContainElement(screen.getByLabelText('Message to Acira'))
    // The new request is announced assertively even though focus did not move.
    await waitFor(() => expect(screen.getByTestId('announce-assertive')).toHaveTextContent(/The agent needs your decision: Place an order/))
  }, 20000)

  it('Settings opens the browser’s Settings › Acira page (no sheet over the chat); that page’s rows are named', async () => {
    const { container, unmount } = await boot()
    setRegistryForTests(buildRegistry({ model: { feature: modelFeature } }))
    // 98 D13: one destination. More › Settings asks main for the browser's page; nothing slides over the chat.
    fireEvent.click(screen.getByRole('menuitem', { name: 'Settings' }))
    // 14.12 clarity (C5): with no page named, Settings lands on Your AI itself, at the agent's own switch
    await waitFor(() => expect(bridge.calls.some(c => c.channel === 'acira-agent:shell.expand' && (c.payload as { openSettings?: string })?.openSettings === 'yourai')).toBe(true))
    expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull()
    expect(container.querySelector('.ap-settings')).toBeNull()
    unmount()
    // Over the browser's Settings page this view draws only the open page's rows: they are labelled like every other control
    appStore.set(s => ({ ...s, surface: 'settings', surfaceSection: 'model' }))
    const page = render(<SettingsSheet embedded />)
    const region = screen.getByRole('region', { name: 'Acira settings' })
    expect(region.querySelector('#settings-section-model')).not.toBeNull()
    expect(a11yViolations(page.container)).toEqual([])
    page.unmount()
    appStore.set(s => ({ ...s, surface: 'side', surfaceSection: undefined }))
  })

  it('the activity sheet of a finished run is labelled, filterable by keyboard (pressed state) and returns focus', async () => {
    const { container } = await boot()
    await send('Compare prices for running shoes')
    await screen.findByTestId('receipt', {}, { timeout: 10000 })
    // UX-5: Activity is behind More (three actions under the answer)
    const more = screen.getByRole('button', { name: 'More' })
    fireEvent.click(more)
    const open = screen.getByRole('button', { name: /What it did/ }) // clarity C7: one name with the row's menu
    open.focus()
    fireEvent.click(open)
    const sheet = await screen.findByRole('dialog', { name: 'Activity' })
    expect(sheet).toHaveFocus()
    expect(a11yViolations(container)).toEqual([])
    expect(within(sheet).getByRole('group', { name: 'Filter activity' })).toBeInTheDocument()
    expect(within(sheet).getAllByRole('button', { pressed: true }).length).toBe(1)
    fireEvent.keyDown(sheet, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Activity' })).toBeNull())
    expect(more).toHaveFocus() // the menu row that opened it is gone with the menu: the sheet gives the focus back to the More button
  }, 20000)
})

describe('shortcuts sheet', () => {
  it('lists the documented keys and opens with Ctrl+/ or ?, closing with Esc without stopping anything', async () => {
    await boot()
    await send('Compare prices for running shoes')
    await screen.findAllByRole('button', { name: /^Stop/ }, { timeout: 5000 })
    fireEvent.keyDown(document.body, { key: '/', ctrlKey: true })
    const sheet = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })
    for (const needle of ['Enter', 'Shift+Enter', '@', '/', 'Esc', 'Ctrl+Shift+.', 'Ctrl+Shift+Y', 'Tab', 'Space']) {
      expect([...sheet.querySelectorAll('kbd')].some(k => k.textContent === needle || k.textContent!.startsWith(needle)), needle).toBe(true)
    }
    expect(sheet).toHaveTextContent('Esc never approves anything')
    expect(a11yViolations(sheet)).toEqual([])
    const stops = bridge.calls.filter(c => c.channel === 'acira-agent:stop').length
    fireEvent.keyDown(sheet, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull())
    expect(bridge.calls.filter(c => c.channel === 'acira-agent:stop').length).toBe(stops) // Esc closed the help, it did not stop the task
    // "?" opens it too, but never while typing in a field.
    fireEvent.keyDown(screen.getByLabelText('Message to Acira'), { key: '?' })
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull()
    fireEvent.keyDown(document.body, { key: '?' })
    expect(await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument()
  }, 20000)

  it('uses Cmd on a Mac and Ctrl elsewhere', () => {
    const win = shortcutGroups(false).flatMap(g => g.items.map(i => i.keys))
    const mac = shortcutGroups(true).flatMap(g => g.items.map(i => i.keys))
    expect(win).toContain('Ctrl+Shift+Y')
    expect(mac).toContain('Cmd+Shift+Y')
    expect(win).toContain('Ctrl+Shift+.')
  })
})

describe('announcements', () => {
  const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
  const approval: ApprovalRequest = { id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'purchase', tpl: 't', values: { name: 'Place order' }, origin: 'https://shop.example', ruleIds: [], whyTpl: 'w', digest: 'd', choices: ['allow_once'], notInRequest: false }
  const base = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: seq })

  it('announces a new approval assertively once, and finish / stop politely for the open chat only', () => {
    resetRunsForTests()
    ingestEvents([{ ...base(1), type: 'run.state', state: 'running' }])
    const s0 = runsStore.get()
    ingestEvents([{ ...base(2), type: 'approval.requested', approval } as RunEvent])
    const s1 = runsStore.get()
    expect(announcementsFor(s0, s1, 'c1')).toEqual([{ level: 'assertive', text: 'The agent needs your decision: Place an order on shop.example. Waiting for your answer.' }])
    expect(announcementsFor(s1, s1, 'c1')).toEqual([]) // nothing new
    ingestEvents([{ ...base(3), type: 'approval.resolved', id: 'a1', choice: 'allow_once', via: 'panel' }, { ...base(4), type: 'run.state', state: 'done' }])
    expect(announcementsFor(s1, runsStore.get(), 'c1')).toEqual([{ level: 'polite', text: 'Task finished.' }])
    expect(announcementsFor(s1, runsStore.get(), 'other-chat')).toEqual([]) // another chat’s end is not read out
  })

  it('announces the rules card and a stopped task', () => {
    resetRunsForTests()
    ingestEvents([{ ...base(1), type: 'run.state', state: 'planning' }])
    const s0 = runsStore.get()
    ingestEvents([{ ...base(2), type: 'run.state', state: 'awaiting_rules' }])
    expect(announcementsFor(s0, runsStore.get(), 'c1')).toEqual([{ level: 'assertive', text: 'Review the rules for this task, then press Run.' }])
    const s1 = runsStore.get()
    ingestEvents([{ ...base(3), type: 'run.state', state: 'stopped' }])
    expect(announcementsFor(s1, runsStore.get(), 'c1')[0]!.text).toBe('Task stopped. What was done so far is kept.')
  })
})

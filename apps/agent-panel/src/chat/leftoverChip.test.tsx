// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// POLISH: a tab Acira opened for an EARLIER chat and left in front is not offered as the page chip of a NEW chat (and is not attached by "attachActive"); a page the person has in front is, as before, and any tab can still be attached by hand.
import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { TabsListItem } from '../ipc/types'
import { appStore, defaultPrefs, frontTabIsAgentLeftover } from '../state/app'
import { ContextChips } from './Dock'
import { buildSendContext } from './useAgentChat'

const mine = (over: Partial<TabsListItem> = {}): TabsListItem => ({ tabId: 't1', profileId: 'p', url: 'https://shop.example/checkout', title: 'Checkout', visible: true, active: true, ...over })
const setTabs = (tabs: TabsListItem[], prefs: Record<string, ReturnType<typeof defaultPrefs>> = {}) => act(() => appStore.set(s => ({ ...s, pageContext: undefined, tabs, prefs })))
afterEach(() => act(() => appStore.set(s => ({ ...s, pageContext: undefined, tabs: [], prefs: {} }))))

describe('the page chip of a chat', () => {
  it('a page the person has in front is offered, as before', () => {
    setTabs([mine()])
    render(<ContextChips chatId="c-new" />)
    expect(screen.getByText('Checkout')).toBeTruthy()
    expect(frontTabIsAgentLeftover(appStore.get(), 'c-new')).toBe(false)
    expect(buildSendContext('c-new').attachActive).toBe(true)
  })
  it('the tab an earlier chat\'s run opened is not offered to a NEW chat, and is not attached to its message', () => {
    setTabs([mine({ openedByChat: 'c-old' })])
    const { container } = render(<ContextChips chatId="c-new" />)
    expect(container.textContent).toBe('')
    expect(frontTabIsAgentLeftover(appStore.get(), 'c-new')).toBe(true)
    expect(buildSendContext('c-new').attachActive).toBe(false)
  })
  it('the chat whose run opened the tab still has it (a follow-up continues there)', () => {
    setTabs([mine({ openedByChat: 'c-old' })])
    render(<ContextChips chatId="c-old" />)
    expect(screen.getByText('Checkout')).toBeTruthy()
    expect(buildSendContext('c-old').attachActive).toBe(true)
  })
  it('the person can still attach that tab by hand: it shows as an attached page', () => {
    setTabs([mine({ openedByChat: 'c-old' })], { 'c-new': { ...defaultPrefs(), attachments: [{ tabId: 't1', allowActions: false }] } })
    render(<ContextChips chatId="c-new" />)
    expect(screen.getByText('Checkout')).toBeTruthy()
  })
})

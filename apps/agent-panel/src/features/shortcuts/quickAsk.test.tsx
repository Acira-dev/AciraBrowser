// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// NG-3: Settings > Ask Acira shortcut, and the shortcuts sheet that lists the key.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { shortcutGroups } from '../../app/shortcuts'
import { QuickAskSection, acceleratorLabel } from './QuickAskSection'

afterEach(() => setIpcForTests(undefined))

const install = (get: unknown, set?: (payload: unknown) => unknown) => {
  const invoke = vi.fn(async (name: string, payload?: unknown) => {
    if (name === 'quickask.get') { if (get instanceof Error) throw get; return get }
    if (name === 'quickask.set') { const out = set ? set(payload) : { enabled: (payload as { enabled: boolean }).enabled, available: true, registered: (payload as { enabled: boolean }).enabled, accelerator: 'CommandOrControl+Shift+Space' }; if (out instanceof Error) throw out; return out }
    return undefined
  })
  setIpcForTests({ invoke: invoke as never })
  return invoke
}

describe('Ask Acira shortcut setting', () => {
  it('shows the key in the person’s own words, on by default, and says nothing is wrong when it works', async () => {
    install({ enabled: true, available: true, registered: true, accelerator: 'CommandOrControl+Shift+Space' })
    render(<QuickAskSection />)
    const box = await screen.findByRole('checkbox', { name: /Use Ctrl\+Shift\+Space to ask Acira from anywhere/ })
    await waitFor(() => expect(box).toBeChecked())
    expect(screen.queryByTestId('quickask-taken')).toBeNull()
    expect(screen.queryByTestId('quickask-unavailable')).toBeNull()
  })

  it('99 SETP-13: lists every Acira shortcut (panel, Stop all, ask from anywhere, shortcuts list, Esc as the person set it); an unavailable window cannot toggle', async () => {
    install({ enabled: true, available: true, registered: true, accelerator: 'CommandOrControl+Shift+Space' })
    const { unmount } = render(<QuickAskSection />)
    const list = await screen.findByTestId('acira-shortcuts')
    for (const text of ['Open or close the side panel', 'Ctrl+Shift+Y', 'Stop all tasks', 'Ctrl+Shift+.', 'Ask Acira from any app', 'Ctrl+Shift+Space', 'Ctrl+/', 'Esc Esc']) expect(list.textContent).toContain(text)
    unmount()
    install({ enabled: true, available: false, registered: false, accelerator: '' })
    render(<QuickAskSection />)
    expect(await screen.findByTestId('quickask-unavailable')).toBeInTheDocument()
    expect(screen.getByRole('checkbox')).toBeDisabled()
  })

  it('turning it off asks the shell and shows the answer; turning it on again re-registers', async () => {
    const invoke = install({ enabled: true, available: true, registered: true, accelerator: 'CommandOrControl+Shift+Space' })
    render(<QuickAskSection />)
    const box = await screen.findByRole('checkbox')
    await waitFor(() => expect(box).toBeChecked())
    await act(async () => { fireEvent.click(box) })
    expect(invoke).toHaveBeenCalledWith('quickask.set', { enabled: false })
    await waitFor(() => expect(box).not.toBeChecked())
    await act(async () => { fireEvent.click(box) })
    expect(invoke).toHaveBeenCalledWith('quickask.set', { enabled: true })
    await waitFor(() => expect(box).toBeChecked())
  })

  it('says so when another app owns the key, and when this window cannot offer it at all', async () => {
    install({ enabled: true, available: true, registered: false, accelerator: 'CommandOrControl+Shift+Space' })
    const { unmount } = render(<QuickAskSection />)
    expect((await screen.findByTestId('quickask-taken')).textContent).toMatch(/already used by another app/)
    unmount()
    install({ enabled: true, available: false, registered: false, accelerator: '' })
    render(<QuickAskSection />)
    expect((await screen.findByTestId('quickask-unavailable')).textContent).toMatch(/private window/)
  })

  it('a setting that cannot be saved is rolled back and says so', async () => {
    install({ enabled: true, available: true, registered: true, accelerator: 'CommandOrControl+Shift+Space' }, () => new Error('no'))
    render(<QuickAskSection />)
    const box = await screen.findByRole('checkbox')
    await waitFor(() => expect(box).toBeChecked())
    await act(async () => { fireEvent.click(box) })
    expect((await screen.findByRole('alert')).textContent).toMatch(/couldn’t be saved/)
    expect(box).toBeChecked()
  })

  it('names the key for the keyboard in use', () => {
    expect(acceleratorLabel('CommandOrControl+Shift+Space', false)).toBe('Ctrl+Shift+Space')
    expect(acceleratorLabel('CommandOrControl+Shift+Space', true)).toBe('Cmd+Shift+Space')
    expect(acceleratorLabel('', false)).toBe('Ctrl+Shift+Space')
  })
})

describe('shortcuts sheet', () => {
  it('lists Ask Acira from any app and where to turn it off', () => {
    for (const mac of [false, true]) {
      const items = shortcutGroups(mac).flatMap(g => g.items)
      const ask = items.find(i => /Ask Acira from any app/.test(i.does))
      expect(ask?.keys).toBe(mac ? 'Cmd+Shift+Space' : 'Ctrl+Shift+Space')
      expect(ask?.note).toMatch(/Settings > Your AI > Help & shortcuts/) // renamed 10 Dec: Settings' Acira's agent is Your AI
    }
  })
})

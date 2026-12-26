// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Acira > Behaviour page (audit 99 SET-1): every row is there in the browser's own rows, flipping one stores its key at once, a row that depends on another is
// disabled with it, the one row that removes a protection says so, and the three settings that live on other pages are one click away.
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BEHAVIOUR_GROUPS } from '@browser/features/acira-rows/behaviourRows'
import { setIpcForTests } from '../../ipc/client'
import { appStore } from '../../state/app'
import { BehaviourSection } from './BehaviourSection'
import { BEHAVIOUR_KEYS } from './keys'

afterEach(() => { setIpcForTests(undefined); appStore.set(s => ({ ...s, settings: {}, settingsSection: undefined })) })
const mock = () => { const invoke = vi.fn(async () => ({ ok: true })); setIpcForTests({ invoke: invoke as never }); return invoke }

describe('Behaviour page', () => {
  it('shows every row the keys define (except the layout choice the page does not offer yet) once, in the page\'s groups', () => {
    mock()
    const { container } = render(<BehaviourSection />)
    const shown = [...container.querySelectorAll('[data-key]')].map(n => n.getAttribute('data-key'))
    expect(shown.sort()).toEqual([...BEHAVIOUR_KEYS].sort())
    expect(screen.getAllByRole('heading', { level: 3 }).map(h => h.textContent)).toEqual(['Search box', 'Tabs and chats', 'Notifications', 'Toolbar', 'Background', 'Side panel', 'While Acira works', 'Chat', 'More'])
    expect(BEHAVIOUR_GROUPS.flatMap(g => g.rows).length).toBe(BEHAVIOUR_KEYS.length)
  })

  it('flipping a switch stores its key at once and the row shows it', () => {
    const invoke = mock()
    render(<BehaviourSection />)
    const sound = within(screen.getByTestId('behaviour-behaviour.sound')).getByRole('switch') as HTMLInputElement
    expect(sound.checked).toBe(false)
    fireEvent.click(sound)
    expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'behaviour.sound', value: true })
    expect(sound.checked).toBe(true)
    const auto = within(screen.getByTestId('behaviour-behaviour.sidePanelAutoOpen')).getByRole('switch') as HTMLInputElement
    expect(auto.checked).toBe(true)
    fireEvent.click(auto)
    expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'behaviour.sidePanelAutoOpen', value: false })
  })

  it('a menu row stores the chosen value, and a bool-valued menu (When I give Acira a task) stores a boolean', () => {
    const invoke = mock()
    render(<BehaviourSection />)
    const esc = within(screen.getByTestId('behaviour-behaviour.escStops')).getByRole('combobox') as HTMLSelectElement
    expect([...esc.options].map(o => o.textContent)).toEqual(['Press once', 'Press twice', 'Off'])
    expect(esc.options[esc.selectedIndex]!.textContent).toBe('Press twice')
    fireEvent.change(esc, { target: { value: '2' } })
    expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'behaviour.escStops', value: 'off' })
    const tasks = within(screen.getByTestId('behaviour-skipRuleReviewWhenCovered')).getByRole('combobox') as HTMLSelectElement
    expect(tasks.options[tasks.selectedIndex]!.textContent).toBe('Show me the plan first')
    fireEvent.change(tasks, { target: { value: '1' } })
    expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'skipRuleReviewWhenCovered', value: true })
    const recent = within(screen.getByTestId('behaviour-behaviour.recentChats')).getByRole('combobox') as HTMLSelectElement
    fireEvent.change(recent, { target: { value: '2' } })
    expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'behaviour.recentChats', value: 10 })
  })

  it('B15: How careful, for new chats is a row: the three words of the box, Ask first on top, stored as the default posture, and it says it is for new chats only', () => {
    const invoke = mock()
    render(<BehaviourSection />)
    const row = screen.getByTestId('behaviour-defaultPosture')
    expect(row.textContent).toMatch(/How careful, for new chats/)
    expect(row.textContent).toMatch(/Chats you already have keep their own choice/)
    const sel = within(row).getByRole('combobox') as HTMLSelectElement
    expect([...sel.options].map(o => o.textContent)).toEqual(['Ask first', 'Read only', 'Act freely'])
    expect(sel.options[sel.selectedIndex]!.textContent).toBe('Ask first')
    fireEvent.change(sel, { target: { value: '1' } })
    expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'defaultPosture', value: 'read_only' })
    fireEvent.change(sel, { target: { value: '2' } })
    expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'defaultPosture', value: 'skip_confirmations' })
  })

  it('the layout row offers the two layouts that exist, and its words follow the chosen one', () => {
    mock()
    render(<BehaviourSection />)
    const row = screen.getByTestId('behaviour-behaviour.layout')
    const select = within(row).getByRole('combobox') as HTMLSelectElement
    expect([...select.options].map(o => o.textContent)).toEqual(['One Acira tab', 'Acira pinned beside your pages'])
    expect(screen.getByText(/Acira opens a tab only when you ask and reuses it for every chat/)).toBeInTheDocument()
    fireEvent.change(select, { target: { value: '1' } })
    expect(screen.getByText(/keeps a pinned tab with your chats/)).toBeInTheDocument()
  })

  it('rows that depend on detection are disabled while it is off; the input-hold switch warns while it is off', () => {
    mock()
    render(<BehaviourSection />)
    const questions = within(screen.getByTestId('behaviour-behaviour.questionsGoTo')).getByRole('combobox') as HTMLSelectElement
    expect(questions.disabled).toBe(false)
    fireEvent.click(within(screen.getByTestId('behaviour-behaviour.detectIntent')).getByRole('switch'))
    expect(questions.disabled).toBe(true)
    expect((within(screen.getByTestId('behaviour-behaviour.unsureGoesTo')).getByRole('combobox') as HTMLSelectElement).disabled).toBe(true)
    expect(screen.queryByTestId('behaviour-warn-behaviour.holdInput')).toBeNull()
    fireEvent.click(within(screen.getByTestId('behaviour-behaviour.holdInput')).getByRole('switch'))
    expect(screen.getByTestId('behaviour-warn-behaviour.holdInput').textContent).toMatch(/clicks and typing reach the page/)
  })

  it('a value stored earlier is what the row shows; a value the row does not offer shows the default', () => {
    mock()
    appStore.set(s => ({ ...s, settings: { 'behaviour.glow': 'subtle', 'behaviour.textSize': 'huge' } }))
    render(<BehaviourSection />)
    const glow = within(screen.getByTestId('behaviour-behaviour.glow')).getByRole('combobox') as HTMLSelectElement
    expect(glow.options[glow.selectedIndex]!.textContent).toBe('Subtle')
    const size = within(screen.getByTestId('behaviour-behaviour.textSize')).getByRole('combobox') as HTMLSelectElement
    expect(size.options[size.selectedIndex]!.textContent).toBe('Standard')
  })

  it('the settings that live on other pages open them', () => {
    const invoke = mock()
    render(<BehaviourSection />)
    fireEvent.click(screen.getByRole('button', { name: 'Open Rules' }))
    expect(invoke).toHaveBeenCalledWith('shell.expand', { openSettings: 'rules' })
    fireEvent.click(screen.getByRole('button', { name: 'Open Recordings & privacy' }))
    expect(invoke).toHaveBeenCalledWith('shell.expand', { openSettings: 'privacy' })
    fireEvent.click(screen.getByRole('button', { name: 'Open Help & shortcuts' }))
    expect(invoke).toHaveBeenCalledWith('shell.expand', { openSettings: 'help' })
  })
})

describe('an explanation belongs to its own setting (build 36)', () => {
  it('stands in the row under its words, and is the control\'s description, not part of its name', () => {
    const { container } = render(<BehaviourSection />)
    const abouts = [...container.querySelectorAll('.ap-rowabout')]
    expect(abouts.length).toBeGreaterThan(5)
    for (const about of abouts) {
      const control = about.closest('[data-key]')!.querySelector('input, select')!
      expect(control.getAttribute('aria-describedby')).toBe(about.id)
      expect(control.getAttribute('aria-label')).not.toContain(about.textContent)
    }
    expect(container.querySelector('[data-key] + p.ap-muted:not([data-tone])')).toBeNull()
  })
})

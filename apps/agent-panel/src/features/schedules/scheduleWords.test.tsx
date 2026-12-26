// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 Insider 2 (founder, 20 Dec 2026: "stop the hourly thing qasap" got a plan card). The chat's answer to the person's words about a schedule: one switched = the line and an Undo; several =
// Settings' own rows with their switches and nothing changed until a pick; deleting asks once, in the chat; none = said, with the way to Settings › Your AI › Schedules. The run is Acira's answer only.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { setLocale } from '@browser/i18n'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { ScheduleWordsReply, scheduleWordsLine } from './ScheduleWordsReply'
import type { ScheduleItem } from './model'

const at = Date.now() + 3_600_000
const REDDIT: ScheduleItem = { id: 's1', title: 'Reddit replies', prompt: 'Reply to new posts on reddit.com', rrule: 'FREQ=HOURLY;BYMINUTE=5', profileId: 'p', posture: 'ask_first', nextRunAt: at, enabled: false, description: 'Every hour at :05' } as ScheduleItem
const NEWS: ScheduleItem = { ...REDDIT, id: 's2', title: 'Hacker News check', enabled: true, description: 'Every hour at :30' }
let list: ScheduleItem[]
let invoke: ReturnType<typeof vi.fn>
const calls = (n: string) => invoke.mock.calls.filter(c => c[0] === n).map(c => c[1])
beforeEach(() => {
  list = [{ ...REDDIT }, { ...NEWS }]
  const handlers: Record<string, (p: any) => unknown> = {
    'schedules.list': () => ({ ok: true, schedules: list, missed: [], proposals: [], startAtLogin: false }),
    'schedules.upsert': (p: { enable: { id: string; enabled: boolean } }) => { list = list.map(s => (s.id === p.enable.id ? { ...s, enabled: p.enable.enabled } : s)); return { ok: true, schedules: list } },
    'schedules.delete': (p: { id: string }) => { list = list.filter(s => s.id !== p.id); return { ok: true } },
  }
  invoke = vi.fn(async (name: string, payload: unknown) => { const h = handlers[name]; if (!h) throw new Error(`no handler ${name}`); return h(payload) })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(async () => { await setLocale('en') })

describe('the chat\'s answer to words about a schedule', () => {
  it('one paused: the plain line, and Undo turns it back on', async () => {
    render(<ScheduleWordsReply values={{ act: 'off', ids: 's1', title: 'Reddit replies', when: 'Every hour at :05', stopped: 0 }} />)
    expect(screen.getByTestId('schedule-words-line')).toHaveTextContent("Paused ‘Reddit replies’ (Every hour at :05). It won’t run until you resume it.")
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(calls('schedules.upsert')).toEqual([{ enable: { id: 's1', enabled: true } }]))
    await waitFor(() => expect(screen.getByTestId('schedule-words-line')).toHaveTextContent('Undone: ‘Reddit replies’ is on again.'))
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('a run stopped with it is said; an old answer whose schedule was turned on since offers no Undo', async () => {
    list = list.map(s => ({ ...s, enabled: true }))
    render(<ScheduleWordsReply values={{ act: 'off', ids: 's1', title: 'Reddit replies', when: 'Every hour at :05', stopped: 1 }} />)
    expect(screen.getByTestId('schedule-words-line')).toHaveTextContent('and stopped the run that was going')
    await waitFor(() => expect(calls('schedules.list').length).toBeGreaterThan(0))
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('several: their switches, nothing changed until one is flipped', async () => {
    render(<ScheduleWordsReply values={{ act: 'pick', want: 'off', ids: 's1,s2' }} />)
    expect(screen.getByTestId('schedule-words-line')).toHaveTextContent('Which one should be paused? Nothing has changed yet.')
    const rows = within(await screen.findByRole('list', { name: 'Scheduled tasks' }))
    expect(rows.getByText('Reddit replies')).toBeInTheDocument()
    expect(rows.getByText('Hacker News check')).toBeInTheDocument()
    expect(calls('schedules.upsert')).toEqual([])
    fireEvent.click(rows.getByRole('checkbox', { name: 'On: Hacker News check' }))
    await waitFor(() => expect(calls('schedules.upsert')).toEqual([{ enable: { id: 's2', enabled: false } }]))
  })

  it('delete asks once in the chat: Keep keeps it, Delete deletes it', async () => {
    const { unmount } = render(<ScheduleWordsReply values={{ act: 'delete_ask', ids: 's2', title: 'Hacker News check', when: 'Every hour at :30' }} />)
    expect(screen.getByTestId('schedule-words-line')).toHaveTextContent("Delete ‘Hacker News check’ (Every hour at :30)? This can’t be undone.")
    fireEvent.click(await screen.findByRole('button', { name: 'Keep' }))
    expect(screen.getByTestId('schedule-words-line')).toHaveTextContent('Kept ‘Hacker News check’.')
    expect(calls('schedules.delete')).toEqual([])
    unmount()
    render(<ScheduleWordsReply values={{ act: 'delete_ask', ids: 's2', title: 'Hacker News check', when: 'Every hour at :30' }} />)
    fireEvent.click(await screen.findByTestId('schedule-words-delete'))
    await waitFor(() => expect(calls('schedules.delete')).toEqual([{ id: 's2' }]))
    await waitFor(() => expect(screen.getByTestId('schedule-words-line')).toHaveTextContent('Deleted ‘Hacker News check’.'))
  })

  it('none: said, with the way to Settings', () => {
    render(<ScheduleWordsReply values={{ act: 'none', want: 'off' }} />)
    expect(screen.getByTestId('schedule-words-line')).toHaveTextContent('None of your schedules matches that. They are all in Settings › Your AI › Schedules.')
    expect(screen.getByRole('button', { name: 'Open Schedules' })).toBeInTheDocument()
  })

  it('a plain stop: what was running, or nothing', () => {
    expect(scheduleWordsLine({ act: 'stopped_running', ids: 's1', title: 'Reddit replies', count: 1 })).toBe('Stopped ‘Reddit replies’, which was running. Its schedule is still on.')
    expect(scheduleWordsLine({ act: 'nothing_running' })).toBe('Nothing is running right now.')
  })

  it.each(['de', 'fr', 'ja', 'ar'] as const)('%s: the words are translated', async (lang) => {
    await setLocale(lang)
    for (const act of ['off', 'pick', 'none', 'delete_ask', 'nothing_running']) expect(scheduleWordsLine({ act, ids: 's1', title: 'R', when: 'W', want: 'off' })).not.toMatch(/Paused ‘|Which one|None of your|Delete ‘|Nothing is running/)
  })
})

describe('the chat\'s answer to words about the agent\'s other own things', () => {
  it('a settings question: one line naming the page and an Open button', async () => {
    const { AgentWordsReply } = await import('./AgentWordsReply')
    render(<AgentWordsReply values={{ area: 'settings', page: 'rules' }} />)
    expect(screen.getByTestId('agent-words-line')).toHaveTextContent('You can change that in Settings › Your AI › Rules.')
    expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument()
  })
  it('a skill: removal asks once (Keep / Remove), Remove removes it', async () => {
    const { AgentWordsReply } = await import('./AgentWordsReply')
    let skills = [{ id: 'k1', name: 'Reddit replier', description: 'Reply on reddit' }]
    const prev = invoke.getMockImplementation()
    invoke.mockImplementation(async (name: string, p: any) => name === 'skills.list' ? skills : name === 'skills.delete' ? (skills = skills.filter(k => k.id !== p.id), { ok: true }) : prev!(name, p))
    render(<AgentWordsReply values={{ area: 'skill', act: 'delete_ask', ids: 'k1', title: 'Reddit replier' }} />)
    expect(screen.getByTestId('agent-words-line')).toHaveTextContent("Remove the skill ‘Reddit replier’? This can’t be undone.")
    fireEvent.click(await screen.findByTestId('agent-words-remove'))
    await waitFor(() => expect(calls('skills.delete')).toEqual([{ id: 'k1' }]))
    await waitFor(() => expect(screen.getByTestId('agent-words-line')).toHaveTextContent('Removed the skill ‘Reddit replier’.'))
  })
  it('what was running: stopped, said plainly', async () => {
    const { agentWordsLine } = await import('./AgentWordsReply')
    expect(agentWordsLine({ area: 'task', act: 'stopped', count: 1, title: 'Read the docs', scheduled: 0 })).toBe('Stopped ‘Read the docs’, which was running.')
    expect(agentWordsLine({ area: 'task', act: 'stopped', count: 2, title: 'x', scheduled: 0 })).toBe('Stopped 2 tasks that were running.')
    expect(agentWordsLine({ area: 'task', act: 'nothing_running' })).toBe('Nothing is running right now.')
  })
})


describe('a stray "stop" in a chat with nothing running (Q4)', () => {
  it('lists what runs elsewhere with its title, its chat and its own Stop; one tap stops that one only', async () => {
    const { AgentWordsReply } = await import('./AgentWordsReply')
    const prev = invoke.getMockImplementation()
    invoke.mockImplementation(async (name: string, p: any) => (name === 'stop' ? { ok: true } : prev!(name, p)))
    const runs = JSON.stringify([{ id: 'r1', chatId: 'c1', title: 'Read the Lyon page', chat: 'Lyon facts' }, { id: 'r2', chatId: 'c2', title: 'Reddit replies', chat: 'Reddit replies', scheduled: true }])
    render(<AgentWordsReply values={{ area: 'task', act: 'pick', runs }} />)
    expect(screen.getByTestId('agent-words-line')).toHaveTextContent('What should stop? Nothing has been stopped yet.')
    expect(screen.getByText('Read the Lyon page')).toBeInTheDocument()
    expect(screen.getByText('Lyon facts')).toBeInTheDocument()
    expect(calls('stop')).toEqual([])
    fireEvent.click(screen.getAllByTestId('agent-words-stop')[0]!)
    await waitFor(() => expect(calls('stop')).toEqual([{ runId: 'r1', chatId: 'c1' }]))
    expect(screen.getAllByTestId('agent-words-stop')).toHaveLength(1)
  })
})

describe('an old stop answer', () => {
  it('never offers Stop again for a run that has ended since', async () => {
    const { AgentWordsReply } = await import('./AgentWordsReply')
    const { runsStore } = await import('../../state/runs')
    runsStore.set((s: any) => ({ ...s, runs: { ...s.runs, rEnded: { runId: 'rEnded', chatId: 'c9', state: 'stopped' } }, order: [...(s.order ?? []), 'rEnded'] }))
    render(<AgentWordsReply values={{ area: 'task', act: 'pick', runs: JSON.stringify([{ id: 'rEnded', chatId: 'c9', title: 'Old task', chat: 'Old chat' }]) }} />)
    expect(screen.queryByTestId('agent-words-stop')).toBeNull()
    expect(screen.getByText('Stopped')).toBeInTheDocument()
  })
})

describe('an old stop answer whose run the panel no longer holds', () => {
  it('reads the chat list: a run whose chat has ended or moved on offers no Stop', async () => {
    const { AgentWordsReply } = await import('./AgentWordsReply')
    const { appStore } = await import('../../state/app')
    appStore.set((s: any) => ({ ...s, chats: [...s.chats, { id: 'cx', title: 'Old chat', updatedAt: 1, state: 'stopped', runId: 'rGone' }] }))
    render(<AgentWordsReply values={{ area: 'task', act: 'pick', runs: JSON.stringify([{ id: 'rGone', chatId: 'cx', title: 'Gone task', chat: 'Old chat' }]) }} />)
    expect(screen.queryByTestId('agent-words-stop')).toBeNull()
  })
})

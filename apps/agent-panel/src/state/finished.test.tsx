// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// agent review: "it finished while you weren't looking". Which ends are announced, which never, and that nothing is announced to a person who is looking.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunEvent, RunState } from '@contracts'
import { appStore } from './app'
import { finishedText, installFinishedWatcher, setPanelOpen, unreadFinishedChats } from './finished'
import { ingestEvents, resetRunsForTests } from './runs'

let off: () => void
let seq = 0
const state = (runId: string, chatId: string, s: RunState): RunEvent => ({ runId, chatId, seq: ++seq, at: 1000 + seq, type: 'run.state', state: s })
const receipt = (runId: string, chatId: string, unknownOutcomes: number): RunEvent => ({ runId, chatId, seq: ++seq, at: 1000 + seq, type: 'receipt', receipt: { durationMs: 1, steps: 1, approvals: 0, blocked: 0, autoCleared: 0, asked: 0, profilesUsed: [], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes } } as unknown as RunEvent)
const chat = (id: string, title: string) => ({ id, title, updatedAt: 1, state: 'idle' } as never)
const toast = () => appStore.get().toast

beforeEach(() => {
  vi.useFakeTimers()
  seq = 0
  resetRunsForTests()
  appStore.set(s => ({ ...s, chatId: 'front', chats: [chat('c1', 'Compare running shoes'), chat('c2', 'Book a table'), chat('front', 'The one on screen')], toast: undefined, settings: {}, replayRunId: undefined, replayChatId: undefined }))
  setPanelOpen(true)
  off = installFinishedWatcher()
})
afterEach(() => { off(); vi.useRealTimers(); resetRunsForTests() })

describe('what ends while the panel is closed', () => {
  it('a task that ends while the panel is closed is announced when it opens, with the chat\'s own title, and the chat is unread until then', () => {
    ingestEvents([state('r1', 'c1', 'running')])
    setPanelOpen(false)
    ingestEvents([state('r1', 'c1', 'done')])
    expect(unreadFinishedChats()).toEqual(['c1'])
    expect(toast()).toBeUndefined()
    setPanelOpen(true)
    expect(toast()?.text).toBe('"Compare running shoes" is done.')
    expect(toast()?.action?.label).toBeTruthy()
    expect(unreadFinishedChats()).toEqual(['c1'])
  })

  it.each([
    ['error', '"Compare running shoes" stopped with a problem.'],
    ['interrupted', '"Compare running shoes" was interrupted.'],
  ] as const)('a task that ended as %s is announced in its own words', (end, text) => {
    ingestEvents([state('r1', 'c1', 'running')]); setPanelOpen(false); ingestEvents([state('r1', 'c1', end)]); setPanelOpen(true)
    expect(toast()?.text).toBe(text)
  })

  it('a task the person stopped is never announced and never unread', () => {
    ingestEvents([state('r1', 'c1', 'running')]); setPanelOpen(false)
    ingestEvents([state('r1', 'c1', 'stopping'), state('r1', 'c1', 'stopped')])
    setPanelOpen(true)
    expect(toast()).toBeUndefined()
    expect(unreadFinishedChats()).toEqual([])
  })

  it('a result the task could not check is said so', () => {
    ingestEvents([state('r1', 'c1', 'running')]); setPanelOpen(false)
    ingestEvents([receipt('r1', 'c1', 1), state('r1', 'c1', 'done')]); setPanelOpen(true)
    expect(toast()?.text).not.toBe('"Compare running shoes" is done.')
    expect(toast()?.text).toContain('Compare running shoes')
  })

  it('two tasks that ended while away are one line with the count, not two toasts', () => {
    ingestEvents([state('r1', 'c1', 'running'), state('r2', 'c2', 'running')]); setPanelOpen(false)
    ingestEvents([state('r1', 'c1', 'done'), state('r2', 'c2', 'done')]); setPanelOpen(true)
    expect(toast()?.text).toBe('2 tasks finished while you were away.')
    expect(toast()?.forChats).toEqual(['c1', 'c2'])
  })

  it('two ends of the same chat count as one chat in the toast\'s list', () => {
    ingestEvents([state('r1', 'c1', 'running')]); setPanelOpen(false); ingestEvents([state('r1', 'c1', 'done')])
    ingestEvents([state('r3', 'c1', 'running')]); ingestEvents([state('r3', 'c1', 'error')]); setPanelOpen(true)
    expect(toast()?.forChats).toEqual(['c1'])
    expect(unreadFinishedChats()).toEqual(['c1'])
  })
})

describe('what is never announced', () => {
  it('a task that ends while the panel is open and in view', () => {
    ingestEvents([state('r1', 'c1', 'running')]); ingestEvents([state('r1', 'c1', 'done')])
    expect(toast()).toBeUndefined()
    expect(unreadFinishedChats()).toEqual([])
  })

  it('the chat on screen, even when it ended while the panel was closed', () => {
    ingestEvents([state('rf', 'front', 'running')]); setPanelOpen(false); ingestEvents([state('rf', 'front', 'done')])
    expect(unreadFinishedChats()).toEqual(['front'])
    setPanelOpen(true)
    expect(toast()).toBeUndefined() // it is in front: seen
    expect(unreadFinishedChats()).toEqual([])
  })

  it('a run first seen already ended (a chat opened from the list, a replay of an old task) is not "finished while you were away"', () => {
    setPanelOpen(false)
    ingestEvents([state('old', 'c1', 'done')])
    setPanelOpen(true)
    expect(toast()).toBeUndefined()
    expect(unreadFinishedChats()).toEqual([])
  })

  it('the Tell me setting off: no toast, but the chat is still unread so the panel lands on it', () => {
    appStore.set(s => ({ ...s, settings: { ...s.settings, 'behaviour.notifyFinished': false } }))
    ingestEvents([state('r1', 'c1', 'running')]); setPanelOpen(false); ingestEvents([state('r1', 'c1', 'done')]); setPanelOpen(true)
    expect(toast()).toBeUndefined()
    expect(unreadFinishedChats()).toEqual(['c1'])
  })
})

describe('the words', () => {
  const f = (chatId: string, unknown = false) => ({ runId: 'r', chatId, state: 'done' as const, unknown })
  it('a title with invisible and bidi characters is cleaned; a very long one is cut with dots; an empty one reads as "your task"', () => {
    appStore.set(s => ({ ...s, chats: [chat('a', 'Pay‮ the ​bill'), chat('b', 'x'.repeat(200)), chat('c', '   ')] }))
    expect(finishedText(f('a'))).toBe('"Pay the bill" is done.')
    const long = finishedText(f('b'))
    expect(long.length).toBeLessThan(80)
    expect(long).toContain('...')
    expect(finishedText(f('c'))).not.toContain('""')
    expect(finishedText(f('zzz'))).not.toContain('undefined')
  })

  it('an address as a title reads as its host', () => {
    appStore.set(s => ({ ...s, chats: [chat('a', 'https://www.example.com/a/very/long/path?x=1')] }))
    expect(finishedText(f('a'))).toContain('example.com')
    expect(finishedText(f('a'))).not.toContain('https://')
  })
})

describe('a toast that is still up when the person arrives at its chat goes away', () => {
  it('opening the chat the toast is about removes the toast; another chat leaves it', () => {
    ingestEvents([state('r1', 'c1', 'running')]); setPanelOpen(false); ingestEvents([state('r1', 'c1', 'done')]); setPanelOpen(true)
    expect(toast()).toBeDefined()
    appStore.set(s => ({ ...s, chatId: 'c2' }))
    expect(toast()).toBeDefined()
    appStore.set(s => ({ ...s, chatId: 'c1' }))
    expect(toast()).toBeUndefined()
    expect(unreadFinishedChats()).toEqual([])
  })
})

describe('the watcher can be installed again after it was removed', () => {
  it('removing it forgets the unread chats and the panel is open again', () => {
    ingestEvents([state('r1', 'c1', 'running')]); setPanelOpen(false); ingestEvents([state('r1', 'c1', 'done')])
    expect(unreadFinishedChats()).toEqual(['c1'])
    off()
    expect(unreadFinishedChats()).toEqual([])
    off = installFinishedWatcher()
    ingestEvents([state('r9', 'c2', 'running')]); ingestEvents([state('r9', 'c2', 'done')])
    expect(toast()).toBeUndefined() // open and in view
  })
})

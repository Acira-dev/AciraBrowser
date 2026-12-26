// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// LIST1 (profiles live64-stall-stop / -edit): one change reaches the panel as several triggers (the run's end, the browser's "chats changed", the answer of a rename) and each was its own request for the whole list.
// One request is on its way at a time; callers that arrive meanwhile share ONE more behind it; the list on screen is never an older read than the one before it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../ipc/client'
import { appStore, loadChats } from './app'

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
const rows = (...titles: string[]) => titles.map((title, i) => ({ id: `c${i}`, title, updatedAt: 10 - i }))

describe('loadChats: never a pile of requests for one change', () => {
  let calls: number
  let answers: Array<() => Promise<unknown>>
  beforeEach(() => {
    calls = 0
    answers = []
    appStore.set(s => ({ ...s, chats: [], chatsLoaded: false }))
    setIpcForTests({ invoke: (async (name: string) => { if (name !== 'chats.list') return {}; calls++; return (answers.shift() ?? (async () => rows('Fresh')))() }) as never })
  })
  afterEach(() => setIpcForTests(undefined))

  it('triggers in the same breath: the first goes out at once, the others share ONE more behind it; every caller settles when its list is in', async () => {
    const settled: number[] = []
    const all = [1, 2, 3, 4, 5].map(n => loadChats().then(() => { settled.push(n); return appStore.get().chats.map(c => c.title) }))
    expect(calls).toBe(1) // nothing waits: the first request is already on its way
    const seen = await Promise.all(all)
    expect(calls).toBe(2) // never five
    expect(seen.every(t => t.join() === 'Fresh')).toBe(true)
    expect(settled).toHaveLength(5)
  })

  it('a trigger that arrives while a request is on its way gets exactly one more after it, with its later state; never two at the same time', async () => {
    let release!: (v: unknown) => void
    answers.push(() => new Promise(r => { release = r })) // the first request is slow and was read before the change
    const first = loadChats()
    const second = loadChats()
    const third = loadChats() // the second and third join one more request
    await sleep(40)
    expect(calls).toBe(1) // the second waits for the first
    release(rows('Before the change'))
    await Promise.all([first, second, third])
    expect(calls).toBe(2)
    expect(appStore.get().chats.map(c => c.title)).toEqual(['Fresh']) // the later read is the one on screen, the older never replaces it
  })

  it('separate changes, each after the previous list came in, each get their own request', async () => {
    await loadChats()
    await loadChats()
    await loadChats()
    expect(calls).toBe(3)
  })

  it('a failed request leaves the list on screen and the next trigger asks again', async () => {
    appStore.set(s => ({ ...s, chats: [{ id: 'k', title: 'Kept', updatedAt: 1, state: 'idle' } as never], chatsLoaded: true }))
    answers.push(async () => { throw new Error('offline') })
    await loadChats()
    expect(appStore.get().chats.map(c => c.title)).toEqual(['Kept'])
    await loadChats()
    expect(calls).toBe(2)
    expect(appStore.get().chats.map(c => c.title)).toEqual(['Fresh'])
  })
})


// agent review: a request that hung for longer than CHATS_HUNG_MS lets the next one go out; if the hung one then answers, its older list must not replace the newer one on screen.
describe('loadChats: an answer that comes late never replaces a newer list', () => {
  afterEach(() => { vi.useRealTimers(); setIpcForTests(undefined) })

  it('the first request hangs, the next one goes out after the wait, and the old answer arriving last does not put the old list back', async () => {
    vi.useFakeTimers()
    appStore.set(s => ({ ...s, chats: [], chatsLoaded: false }))
    const queue: Array<() => Promise<unknown>> = []
    let releaseOld!: (v: unknown) => void
    queue.push(() => new Promise(r => { releaseOld = r }))
    queue.push(async () => rows('Newer'))
    setIpcForTests({ invoke: (async (name: string) => (name === 'chats.list' ? (queue.shift() ?? (async () => rows('Newer')))() : {})) as never })
    const first = loadChats() // hangs
    const second = loadChats() // waits for the first, then goes out on its own after the hung wait
    await vi.advanceTimersByTimeAsync(10_500)
    await second
    expect(appStore.get().chats.map(c => c.title)).toEqual(['Newer'])
    releaseOld(rows('Older')) // the old request finally answers
    await first
    expect(appStore.get().chats.map(c => c.title)).toEqual(['Newer'])
  })
})

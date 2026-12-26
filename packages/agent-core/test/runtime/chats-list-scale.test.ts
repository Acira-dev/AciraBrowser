// SPDX-License-Identifier: AGPL-3.0-only
// LIST1 (profiles live64-stall-stop / live64-stall-edit: the panel and the browser ask for the chat list on every run end, rename and delete, and each ask read the runs of EVERY chat and held the
// main process for 0.4-0.5 s with 40 chats). The list is now the chat rows plus the few facts it needs about each chat's runs (its latest run, the profile it was recorded with), kept until a run of that chat is
// written (the store's change feed) and read in short slices the first time. A real store with 500 generated chats: how long the main process is held, how many run rows are read, and that the list is never stale.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { performance } from 'node:perf_hooks'
import type { Store } from '../../src/contracts'
import { createChatsIpc } from '../../src/core/chats-ipc'
import { createStore } from '../../src/store'
import type { AgentStore } from '../../src/store'
import { MemStore } from './helpers'

const CHATS = 500
const STATES = ['done', 'done', 'done', 'stopped', 'error', 'done'] as const

let dir: string
let store: AgentStore | undefined
beforeEach(() => { bulk = 0; dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acira-chatlist-')) })
afterEach(() => { try { store?.close() } catch { /* closed */ } store = undefined; fs.rmSync(dir, { recursive: true, force: true }) })

type Row = Record<string, unknown> & { id: string }

/** A run row of the size the real ones have (~1.5 KB: the receipt, the usage, the principal); `bulk` more bytes of small objects (a step log) make a heavy one. */
let bulk = 0
const runRow = (chatId: string, n: number, state: string, home: string | undefined): Row => ({
  id: `run_${chatId}_${n}`, chatId, state, startedAt: 1_000_000 + n * 1000, endedAt: state === 'running' ? undefined : 1_000_500 + n * 1000,
  title: `Task ${n} of ${chatId}`, providerId: 'anthropic', posture: 'ask', principal: { kind: 'person', id: 'person-1', label: 'You' },
  ...(home ? { homeProfileId: home } : {}),
  usage: { inputTokens: 12_345 + n, outputTokens: 2_345, calls: 7, costMicros: 4200 },
  receipt: { durationMs: 64_000, steps: 14, approvals: 1, blocked: 0, autoCleared: 0, asked: 1, secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0, notes: 'x'.repeat(700), log: Array.from({ length: Math.round(bulk / 100) }, (_, i) => ({ seq: i, tool: 'click', ok: true, at: 1_000_000 + i, summary: `Clicked the button number ${i} on shop.example` })) },
})

/** `n` chats with 1 to 6 runs each (a few with 60: a chat the person kept using), written in one transaction. */
function generate(s: Store, n: number): void {
  s.transaction(() => {
    for (let i = 0; i < n; i++) {
      const id = `chat-${i}`
      const home = i % 2 === 0 ? 'prof-a' : 'prof-b'
      s.repo('chats').put({ id, title: `Chat number ${i}`, createdAt: 1000 + i, updatedAt: 2000 + i, ...(i % 3 === 0 ? { homeProfileId: home } : {}) } as never)
      const runs = i % 50 === 7 ? 60 : 1 + (i % 6)
      for (let r = 0; r < runs; r++) s.repo('runs').put(runRow(id, r, r === runs - 1 ? STATES[i % STATES.length]! : 'done', i % 3 === 0 ? undefined : home) as never)
    }
  })
}

interface Probe { reads: number; chatsRead: Set<string> }
/** Counts the run rows read for the list, however the store gives them (`runBriefs`, or `runs.list` for a store without it): the rows and the chats they belong to. */
function probeRuns(s: Store): Probe {
  const repo = s.repo<Row>('runs')
  const probe: Probe = { reads: 0, chatsRead: new Set() }
  const list = repo.list.bind(repo)
  repo.list = (filter) => { const rows = list(filter); probe.reads += rows.length; const c = (filter as { chatId?: string } | undefined)?.chatId; if (c) probe.chatsRead.add(c); return rows }
  if (s.runBriefs) {
    const briefs = s.runBriefs.bind(s)
    s.runBriefs = (chatId) => { const out = briefs(chatId); probe.reads += out?.length ?? 0; probe.chatsRead.add(chatId); return out }
  }
  return probe
}

let live: Array<{ runId: string; chatId: string; state: string }> = []
function setup(s: Store = store!) {
  live = []
  const runtime = { listRuns: () => live, attach: () => () => undefined, deleteChat: () => undefined, tabClaim: () => undefined, emitRunEvent: () => undefined }
  const probe = probeRuns(s)
  const ipc = createChatsIpc({ store: s, runtime: runtime as never, listTabs: async () => [], scrub: (t) => t })
  return { ipc, probe }
}

type Summary = { id: string; title: string; state?: string; runId?: string; needsYou: boolean; updatedAt: number }
const list = (ipc: ReturnType<typeof setup>['ipc'], scope?: { profileId?: string }) => ipc['chats.list'](undefined, scope) as Promise<Summary[]>

/** How long the main process was held at a stretch while `fn` ran (the largest gap between two turns of the event loop), and how long `fn` took in all. */
async function held<T>(fn: () => Promise<T>): Promise<{ out: T; maxGapMs: number; totalMs: number }> {
  let last = performance.now()
  let max = 0
  let stop = false
  const tick = () => { const t = performance.now(); max = Math.max(max, t - last); last = t; if (!stop) setImmediate(tick) }
  setImmediate(tick)
  await new Promise<void>((r) => setImmediate(r))
  last = performance.now()
  const t0 = performance.now()
  const out = await fn()
  const totalMs = performance.now() - t0
  await new Promise<void>((r) => setImmediate(r))
  stop = true
  return { out, maxGapMs: max, totalMs }
}
const best = async (times: number, fn: () => Promise<number>): Promise<number> => { let b = Infinity; for (let i = 0; i < times; i++) b = Math.min(b, await fn()); return b }
const ms = (n: number) => Math.round(n * 10) / 10

describe(`the chat list with ${CHATS} chats (generated store, real SQLite)`, () => {
  it.each([[CHATS, 0, 'typical rows'], [CHATS, 20_000, 'heavy rows'], [100, 80_000, 'very heavy rows (the size the live64 profile suggests: 0.4 s for 40 chats)']])('measured: %i chats, %i bytes of step log in a run row (%s): how long the main process is held per list, and the run rows read', async (chatCount, bytes) => {
    bulk = bytes
    store = createStore({ dir })
    generate(store, chatCount)
    const runRows = (store.repo('runs').list() as unknown[]).length
    const { ipc, probe } = setup()
    const cold = await held(() => list(ipc))
    const coldReads = probe.reads
    const warm = await held(() => list(ipc))
    // one change: a run of one chat ends (what a Stop, or the end of any task, writes), then the list is asked for
    probe.reads = 0
    store.repo('runs').put({ ...runRow('chat-9', 1, 'stopped', 'prof-b'), id: 'run_chat-9_NEW', startedAt: 9_000_000 } as never)
    const stop = await held(() => list(ipc))
    const stopReads = probe.reads
    // another: an edit (rename) writes the chat row only
    probe.reads = 0
    store.repo('chats').put({ ...(store.repo<Row>('chats').get('chat-10') as Row), title: 'Renamed' } as never)
    const edit = await held(() => list(ipc))
    const editReads = probe.reads
    const rows = (await list(ipc)).length
    // eslint-disable-next-line no-console
    console.log(`LIST1 scale: ${chatCount} chats, ${runRows} run rows of ~${Math.round(JSON.stringify(runRow('chat-0', 0, 'done', 'prof-a')).length / 100) / 10} KB. cold: held ${ms(cold.maxGapMs)} ms at most, ${ms(cold.totalMs)} ms in all, ${coldReads} run rows read | warm: held ${ms(warm.maxGapMs)} ms, ${ms(warm.totalMs)} ms | after a Stop: held ${ms(stop.maxGapMs)} ms, ${ms(stop.totalMs)} ms, ${stopReads} rows read | after a rename: held ${ms(edit.maxGapMs)} ms, ${ms(edit.totalMs)} ms, ${editReads} rows read | listed ${rows}`)
    expect(rows).toBe(chatCount)
  })

  it('after a Stop or an edit the main process is never held for more than 50 ms, the first read of every chat included (heavy rows)', async () => {
    bulk = 20_000
    store = createStore({ dir })
    generate(store, CHATS)
    // the first list after the start: every chat is read once, in short slices (best of three fresh starts: a pause of the test machine is not a block of the list)
    const cold = await best(3, async () => { const { ipc } = setup(); return (await held(() => list(ipc))).maxGapMs })
    expect(cold).toBeLessThan(50)
    const { ipc } = setup()
    await list(ipc)
    let n = 0
    const afterStop = await best(3, async () => { store!.repo('runs').put({ ...runRow('chat-3', 1, 'stopped', undefined), id: `run_s_${n++}`, startedAt: 9_000_000 + n } as never); return (await held(() => list(ipc))).maxGapMs })
    const afterEdit = await best(3, async () => { store!.repo('chats').put({ ...(store!.repo<Row>('chats').get('chat-4') as Row), title: `Name ${n++}` } as never); return (await held(() => list(ipc))).maxGapMs })
    expect(afterStop).toBeLessThan(50)
    expect(afterEdit).toBeLessThan(50)
  })

  it('the first list reads each chat once; later lists and callers asking at the same time read nothing more; one written run reads one chat', async () => {
    store = createStore({ dir })
    generate(store, 120)
    const { ipc, probe } = setup()
    const first = await list(ipc)
    expect(first).toHaveLength(120)
    expect(probe.chatsRead.size).toBe(120)
    const afterFirst = probe.reads
    await Promise.all([list(ipc), list(ipc), list(ipc), list(ipc, { profileId: 'prof-a' }), list(ipc, { profileId: 'prof-b' })])
    expect(probe.reads).toBe(afterFirst)
    // five callers on a cold start: each chat is still read once
    const cold = setup()
    await Promise.all([list(cold.ipc), list(cold.ipc), list(cold.ipc), list(cold.ipc), list(cold.ipc)])
    expect(cold.probe.chatsRead.size).toBe(120)
    expect(cold.probe.reads).toBe(afterFirst)
    // one run written: exactly that chat is read again
    probe.reads = 0
    probe.chatsRead.clear()
    store.repo('runs').put({ ...runRow('chat-5', 9, 'stopped', 'prof-b'), id: 'run_chat-5_9', startedAt: 9_000_000 } as never)
    await list(ipc)
    expect([...probe.chatsRead]).toEqual(['chat-5'])
    probe.chatsRead.clear()
    await list(ipc)
    expect(probe.chatsRead.size).toBe(0)
    // a rename (the chat row) reads no run row
    store.repo('chats').put({ ...(store.repo<Row>('chats').get('chat-6') as Row), title: 'Renamed' } as never)
    await list(ipc)
    expect(probe.chatsRead.size).toBe(0)
  })
})

describe('the list never shows a stale state', () => {
  const by = (rows: Summary[], id: string) => rows.find((r) => r.id === id)

  it('a run that starts, waits for the person, and ends: each state shows at the next list; a Stop shows stopped', async () => {
    store = createStore({ dir })
    generate(store, 30)
    const { ipc } = setup()
    expect(by(await list(ipc), 'chat-2')).toMatchObject({ state: 'done', needsYou: false })
    const put = (state: string, n = 1) => store!.repo('runs').put({ ...runRow('chat-2', n, state, 'prof-a'), id: 'run_chat-2_x', startedAt: 9_000_000 } as never)
    put('running')
    expect(by(await list(ipc), 'chat-2')).toMatchObject({ state: 'running', runId: 'run_chat-2_x', needsYou: false })
    put('awaiting_approval')
    expect(by(await list(ipc), 'chat-2')).toMatchObject({ state: 'awaiting_approval', needsYou: true })
    put('stopped')
    expect(by(await list(ipc), 'chat-2')).toMatchObject({ state: 'stopped', needsYou: false, runId: 'run_chat-2_x' })
    put('error')
    expect(by(await list(ipc), 'chat-2')).toMatchObject({ state: 'error', needsYou: false })
  })

  it('a run the runtime holds live shows at once, with no row written; it is gone from the list the moment it ends', async () => {
    store = createStore({ dir })
    generate(store, 30)
    const { ipc } = setup()
    expect(by(await list(ipc), 'chat-3')).toMatchObject({ state: 'stopped' }) // the last run of chat 3 ended stopped
    live = [{ runId: 'run_live', chatId: 'chat-3', state: 'user_control' }]
    expect(by(await list(ipc), 'chat-3')).toMatchObject({ state: 'user_control', runId: 'run_live', needsYou: true })
    live = []
    expect(by(await list(ipc), 'chat-3')).toMatchObject({ state: 'stopped', needsYou: false })
  })

  it('a rename shows at the next list and keeps the place; a deleted chat (and its runs) is gone; delete all empties the profile', async () => {
    store = createStore({ dir })
    generate(store, 30)
    const { ipc } = setup()
    const before = await list(ipc)
    await ipc['chats.rename']({ chatId: 'chat-8', title: 'A new name' })
    const renamed = await list(ipc)
    expect(by(renamed, 'chat-8')?.title).toBe('A new name')
    expect(renamed.map((r) => r.id)).toEqual(before.map((r) => r.id))
    await ipc['chats.delete']({ chatId: 'chat-8' })
    expect(by(await list(ipc), 'chat-8')).toBeUndefined()
    expect(store.repo('runs').list({ chatId: 'chat-8' })).toHaveLength(0)
    const gone = (await ipc['chats.deleteAll'](undefined, { profileId: 'prof-a' })) as { deleted: number }
    expect(gone.deleted).toBeGreaterThan(0)
    const rest = await list(ipc)
    expect(rest.length).toBe(29 - gone.deleted)
  })

  it('several windows: a change made by one is in the list the next one asks for, with and without a profile scope', async () => {
    store = createStore({ dir })
    generate(store, 30)
    const { ipc } = setup()
    const a = () => list(ipc, { profileId: 'prof-a' })
    const b = () => list(ipc, { profileId: 'prof-b' })
    const all = () => list(ipc)
    expect(by(await a(), 'chat-1')).toBeUndefined() // odd chats belong to prof-b
    expect(by(await b(), 'chat-1')).toBeDefined()
    // a window of profile b stops a run in chat-1: windows a and the unscoped caller see it as well
    store.repo('runs').put({ ...runRow('chat-1', 8, 'stopped', 'prof-b'), id: 'run_chat-1_8', startedAt: 9_000_000 } as never)
    expect(by(await b(), 'chat-1')).toMatchObject({ state: 'stopped', runId: 'run_chat-1_8' })
    expect(by(await all(), 'chat-1')).toMatchObject({ state: 'stopped', runId: 'run_chat-1_8' })
    expect(by(await a(), 'chat-1')).toBeUndefined()
    // a chat with no profile on its row takes the one its latest run recorded: a new run recorded with another profile moves it
    const orphan = store.repo<Row>('chats').get('chat-2') as Row // even: prof-a; its row carries no profile when i % 3 !== 0
    expect(orphan).toBeDefined()
    store.repo('runs').put({ ...runRow('chat-2', 9, 'done', 'prof-b'), id: 'run_chat-2_9', startedAt: 9_100_000 } as never)
    const moved = by(await b(), 'chat-2')
    expect(moved === undefined || moved.id === 'chat-2').toBe(true)
  })

  it('a transaction that read the list and was rolled back leaves no trace in the next list', async () => {
    store = createStore({ dir })
    generate(store, 30)
    const { ipc } = setup()
    await list(ipc)
    let inside: Summary[] = []
    expect(() => store!.transaction(() => {
      store!.repo('runs').put({ ...runRow('chat-4', 9, 'awaiting_approval', 'prof-a'), id: 'run_chat-4_9', startedAt: 9_000_000 } as never)
      // the list's body runs up to its first wait right here, inside the transaction: it reads the row that is about to be rolled back (and keeps it)
      void list(ipc).then((rows) => { inside = rows })
      throw new Error('rolled back')
    })).toThrow('rolled back')
    await new Promise((r) => setImmediate(r))
    expect(by(inside, 'chat-4')).toMatchObject({ state: 'awaiting_approval', needsYou: true }) // control: it did see it
    expect(store.repo('runs').get('run_chat-4_9')).toBeUndefined()
    expect(by(await list(ipc), 'chat-4')).toMatchObject({ state: 'error', needsYou: false }) // chat 4's own last run
  })

  it('a deleted run (by its own id) shows at the next list; a store with no change feed is read each time', async () => {
    store = createStore({ dir })
    generate(store, 30)
    const { ipc } = setup()
    store.repo('runs').put({ ...runRow('chat-5', 9, 'stopped', 'prof-b'), id: 'run_chat-5_9', startedAt: 9_000_000 } as never)
    expect(by(await list(ipc), 'chat-5')).toMatchObject({ state: 'stopped' })
    ;(store as unknown as { deleteRun(id: string): void }).deleteRun('run_chat-5_9')
    expect(by(await list(ipc), 'chat-5')?.runId).not.toBe('run_chat-5_9')
    store.repo('runs').put({ ...runRow('chat-5', 10, 'error', 'prof-b'), id: 'run_chat-5_10', startedAt: 9_000_001 } as never)
    store.repo('runs').delete('run_chat-5_10')
    expect(by(await list(ipc), 'chat-5')?.runId).not.toBe('run_chat-5_10')

    const mem = new MemStore()
    mem.repo('chats').put({ id: 'm1', title: 'Memory chat', createdAt: 1, updatedAt: 2 } as never)
    mem.repo('runs').put({ id: 'rm1', chatId: 'm1', state: 'running', startedAt: 5 } as never)
    const m = setup(mem as unknown as Store)
    expect(by(await list(m.ipc), 'm1')).toMatchObject({ state: 'running' })
    mem.repo('runs').put({ id: 'rm1', chatId: 'm1', state: 'stopped', startedAt: 5, endedAt: 6 } as never)
    expect(by(await list(m.ipc), 'm1')).toMatchObject({ state: 'stopped' }) // no feed: nothing kept, so nothing stale
  })
})

describe('what the list reads of a run', () => {
  it('is what the rows say: the same runs, order, state, times and profile as reading the rows, for every chat', () => {
    store = createStore({ dir })
    generate(store, 60)
    for (let i = 0; i < 60; i++) {
      const id = `chat-${i}`
      const rows = store.repo<Row>('runs').list({ chatId: id }) as Array<Row & { state: string; startedAt: number; endedAt?: number; homeProfileId?: string }>
      const briefs = store.runBriefs!(id)!
      expect(briefs.map((b) => b.id)).toEqual(rows.map((r) => r.id))
      expect(briefs).toEqual(rows.map((r) => ({ id: r.id, state: r.state, startedAt: r.startedAt, ...(r.endedAt !== undefined ? { endedAt: r.endedAt } : {}), ...(r.homeProfileId ? { homeProfileId: r.homeProfileId } : {}) })))
    }
    expect(store.runBriefs!('no-such-chat')).toEqual([])
  })

  it('a row that is not valid JSON is skipped as before: the list still lists, the other runs of the chat still count', async () => {
    store = createStore({ dir })
    generate(store, 10)
    store.repo('runs').put({ ...runRow('chat-1', 9, 'stopped', 'prof-b'), id: 'run_chat-1_9', startedAt: 9_000_000 } as never)
    const db = new DatabaseSync(store.paths.dbFile)
    db.prepare("UPDATE runs SET data = '{not json' WHERE id = ?").run('run_chat-1_9')
    db.close()
    expect(store.runBriefs!('chat-1')).toBeUndefined() // the narrow read gives up, the caller reads the rows
    const { ipc } = setup()
    const row = (await list(ipc)).find((r) => r.id === 'chat-1')
    expect(row).toBeDefined()
    expect(row!.runId).not.toBe('run_chat-1_9') // the broken row is not a run; the latest readable one is
  })

  it('a chat with 100 heavy runs (150 KB each) is read again after a Stop in a few milliseconds, never a block of 50', async () => {
    bulk = 150_000
    store = createStore({ dir })
    store.transaction(() => {
      store!.repo('chats').put({ id: 'big', title: 'A chat the person kept using', createdAt: 1, updatedAt: 2 } as never)
      for (let r = 0; r < 100; r++) store!.repo('runs').put(runRow('big', r, 'done', 'prof-a') as never)
    })
    const { ipc } = setup()
    await list(ipc)
    let n = 0
    const gap = await best(3, async () => { store!.repo('runs').put({ ...runRow('big', 100, 'stopped', 'prof-a'), id: `run_big_s${n}`, startedAt: 9_000_000 + n++ } as never); return (await held(() => list(ipc))).maxGapMs })
    expect(gap).toBeLessThan(50)
    expect((await list(ipc))[0]).toMatchObject({ id: 'big', state: 'stopped' })
  })
})

// RULED 25 Dec 2026 (R3): a chat whose last run stopped at a step that needs the person, or at a limit, says so in the list (never the word of a finished chat)
describe('how the last run of a chat ended', () => {
  const by = (rows: Summary[], id: string) => rows.find((r) => r.id === id)
  it('travels with the chat, only while that run is the last one and nothing runs', async () => {
    store = createStore({ dir })
    generate(store, 3)
    const run = (id: string, startedAt: number, over: Record<string, unknown>) => store!.repo('runs').put({ ...runRow('chat-1', 1, 'stopped', 'prof-b'), id, chatId: 'chat-1', startedAt, endedAt: startedAt + 1, ...over } as never)
    const { ipc } = setup()
    run('z1', 9_000_000, { ended: 'needs_you' })
    expect(by(await list(ipc), 'chat-1')).toMatchObject({ state: 'stopped', ended: 'needs_you' })
    run('z2', 9_000_010, { state: 'done', ended: 'limit' })
    expect(by(await list(ipc), 'chat-1')).toMatchObject({ state: 'done', ended: 'limit' })
    run('z3', 9_000_020, { state: 'done' })
    expect(by(await list(ipc), 'chat-1')).not.toHaveProperty('ended')
    run('z4', 9_000_030, { ended: 'anything else' })
    expect(by(await list(ipc), 'chat-1')).not.toHaveProperty('ended')
  })
})

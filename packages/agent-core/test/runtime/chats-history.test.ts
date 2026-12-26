// SPDX-License-Identifier: AGPL-3.0-only
// HI-3: search what was said (not only titles), "Export all" with the conversation text, "Delete all history" (scoped, never under a running task) and the event
// retention that is tied to the recording retention.
import { describe, expect, it } from 'vitest'
import type { RunEvent, RunState } from '../../src/contracts'
import { createChatsIpc, foldForSearch, messageText, searchWords, snippetAround } from '../../src/core/chats-ipc'
import { DEFAULT_EVENT_RETENTION_DAYS, eventRetentionDays, eventRetentionMs, sweepEvents } from '../../src/replay/retention'
import { MemStore } from './helpers'

type Row = Record<string, unknown> & { id: string }
const DAY = 24 * 60 * 60 * 1000

function setup(opts: { live?: string[] } = {}) {
  const store = new MemStore()
  const chats = store.repo<Row>('chats')
  const runs = store.repo<Row>('runs')
  const messages = store.repo<Row>('messages')
  const deleted: string[] = []
  const add = (chatId: string, home: string, turns: Array<[role: string, text: string]>, summaries: string[] = [], updatedAt = 100) => {
    chats.put({ id: chatId, title: 'Chat ' + chatId, createdAt: 1, updatedAt, homeProfileId: home })
    runs.put({ id: 'run-' + chatId, chatId, state: 'done', startedAt: 10, endedAt: 20, homeProfileId: home })
    turns.forEach(([role, text], i) => messages.put({ id: `m-${chatId}-${i}`, chatId, ord: i, createdAt: 5 + i, ui: { id: `m-${chatId}-${i}`, role, parts: [{ type: 'text', text }, { type: 'file', filename: 'big.pdf', url: 'data:application/pdf;base64,AAAA' }] } }))
    summaries.forEach((summary, i) => store.appendEvent({ runId: 'run-' + chatId, chatId, seq: i + 1, at: 11 + i, type: 'step', step: { workerId: 'root', tool: 'act', kind: 'click', profile: { profileId: home, label: 'A', name: 'P', home: true }, summary, delivery: 'done' } } as unknown as RunEvent))
  }
  add('c-flights', 'prof-a', [['user', 'Find me a cheap flight to Lisbon in March'], ['assistant', 'I found three options. The cheapest one is the TAP flight at 89 euros.']], ['Clicked "Search flights" on kiwi.example'], 300)
  add('c-recipe', 'prof-a', [['user', 'Quel est le temps de cuisson pour une ratatouille ?'], ['assistant', 'Environ 45 minutes à 180 degrés.']], [], 200)
  add('c-bank', 'prof-b', [['user', 'Show my Lisbon hotel booking']], [], 400)
  const runtime = {
    listRuns: () => (opts.live ?? []).map((chatId) => ({ runId: 'run-' + chatId, chatId, state: 'running' as RunState })),
    attach: () => () => undefined,
    deleteChat: (id: string) => deleted.push(id),
    tabClaim: () => undefined,
  }
  const ipc = createChatsIpc({ store, runtime: runtime as never, listTabs: async () => [], scrub: (t) => t.replace(/hunter2/g, '[redacted]'), now: () => 999 })
  return { store, chats, runs, messages, ipc, deleted, add }
}

const A = { profileId: 'prof-a' }
type Hit = { id: string; where: string; snippet: string; title: string }

describe('search helpers', () => {
  it('fold ignores case and accents without changing positions; words are split and capped', () => {
    expect(foldForSearch('Crème Brûlée À Paris')).toBe('creme brulee a paris')
    expect(foldForSearch('Crème').length).toBe('Crème'.length)
    expect(searchWords('  Lisbon   FLIGHT ')).toEqual(['lisbon', 'flight'])
    expect(searchWords('a b c d e f g h i j')).toHaveLength(8)
  })
  it('messageText keeps only text parts', () => {
    expect(messageText({ parts: [{ type: 'text', text: 'hello' }, { type: 'file', url: 'data:x' }, { type: 'tool-act', output: 'secret page text' }, { type: 'text', text: 'world' }] })).toBe('hello world')
    expect(messageText(undefined)).toBe('')
  })
  it('a snippet is one short line around the first match', () => {
    const text = 'a '.repeat(60) + 'the TAP flight costs 89 euros' + ' b'.repeat(60)
    const s = snippetAround(text, ['flight'])
    expect(s).toContain('flight')
    expect(s.length).toBeLessThan(110)
    expect(s).not.toMatch(/\n/)
  })
})

describe('chats.search', () => {
  it('finds a chat by what the person or the agent said, newest first', async () => {
    const { ipc } = setup()
    const hits = (await ipc['chats.search']({ query: 'lisbon' })) as Hit[]
    expect(hits.map((h) => h.id)).toEqual(['c-bank', 'c-flights'])
    expect(hits.every((h) => h.where === 'message')).toBe(true)
    expect(hits.find((h) => h.id === 'c-flights')?.snippet).toMatch(/Lisbon/)
  })

  it('every word must be there, in any order; accents and case do not matter', async () => {
    const { ipc } = setup()
    expect(((await ipc['chats.search']({ query: 'cheapest TAP' })) as Hit[]).map((h) => h.id)).toEqual(['c-flights'])
    expect(((await ipc['chats.search']({ query: 'RATATOUILLE cuisson' })) as Hit[]).map((h) => h.id)).toEqual(['c-recipe'])
    expect(((await ipc['chats.search']({ query: 'degres 180' })) as Hit[]).map((h) => h.id)).toEqual(['c-recipe']) // "degrés" without its accent
    expect(await ipc['chats.search']({ query: 'lisbon ratatouille' })).toEqual([])
  })

  it('also finds what the agent DID (step summaries) when no message says it', async () => {
    const { ipc } = setup()
    const hits = (await ipc['chats.search']({ query: 'kiwi.example' })) as Hit[]
    expect(hits).toEqual([expect.objectContaining({ id: 'c-flights', where: 'step' })])
  })

  it('is limited to the asking profile', async () => {
    const { ipc } = setup()
    expect(((await ipc['chats.search']({ query: 'lisbon' }, A)) as Hit[]).map((h) => h.id)).toEqual(['c-flights'])
    expect(await ipc['chats.search']({ query: 'hotel booking' }, A)).toEqual([])
  })

  it('a query that is too short or empty returns nothing; the snippet is scrubbed of secrets', async () => {
    const { ipc, add } = setup()
    expect(await ipc['chats.search']({ query: 'a' })).toEqual([])
    expect(await ipc['chats.search']({ query: '   ' })).toEqual([])
    expect(await ipc['chats.search']({})).toEqual([])
    add('c-secret', 'prof-a', [['user', 'my password is hunter2 for the wifi']])
    const hit = ((await ipc['chats.search']({ query: 'password wifi' })) as Hit[])[0]
    expect(hit?.snippet).not.toMatch(/hunter2/)
    expect(hit?.snippet).toMatch(/redacted/)
  })
})

describe('chats.deleteAll', () => {
  it('deletes every chat the profile may see (messages, runs, events), none of another profile\'s', async () => {
    const { ipc, chats, runs, messages, deleted } = setup()
    expect(await ipc['chats.deleteAll'](undefined, A)).toEqual({ ok: true, deleted: 2, skipped: 0 })
    expect(deleted.sort()).toEqual(['c-flights', 'c-recipe'])
    expect(chats.list().map((c) => c.id)).toEqual(['c-bank'])
    expect(runs.list().map((r) => r.id)).toEqual(['run-c-bank'])
    expect(messages.list().every((m) => m.chatId === 'c-bank')).toBe(true)
  })

  it('a chat with a run still going is kept and counted', async () => {
    const { ipc, chats } = setup({ live: ['c-flights'] })
    expect(await ipc['chats.deleteAll'](undefined, A)).toEqual({ ok: true, deleted: 1, skipped: 1 })
    expect(chats.list().map((c) => c.id).sort()).toEqual(['c-bank', 'c-flights'])
  })

  it('no scope (an in-process caller) wipes all; with nothing to delete it says so', async () => {
    const { ipc } = setup()
    expect(await ipc['chats.deleteAll']()).toMatchObject({ deleted: 3 })
    expect(await ipc['chats.deleteAll']()).toEqual({ ok: true, deleted: 0, skipped: 0 })
  })
})

describe('Export all', () => {
  it('with messages:true each chat carries its conversation as text only (no file bytes), scrubbed', async () => {
    const { ipc, add } = setup()
    add('c-secret', 'prof-a', [['user', 'the code is hunter2']], [], 50)
    const out = (await ipc['audit.export']({ messages: true }, A)) as { chats: Array<{ chat: { id: string }; messages?: Array<{ role: string; text: string }> }> }
    expect(out.chats.map((c) => c.chat.id).sort()).toEqual(['c-flights', 'c-recipe', 'c-secret'])
    const flights = out.chats.find((c) => c.chat.id === 'c-flights')
    expect(flights?.messages?.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(JSON.stringify(out)).not.toMatch(/base64|big\.pdf|hunter2/)
  })
  it('without the flag the export is unchanged (runs and events only)', async () => {
    const { ipc } = setup()
    const out = (await ipc['audit.export']({}, A)) as { chats: Array<{ messages?: unknown }> }
    expect(out.chats.every((c) => c.messages === undefined)).toBe(true)
  })
})

describe('event retention is tied to the recording retention', () => {
  it('the stored choice is one of the offered values, else the default', () => {
    for (const v of [0, 30, 90, 365]) expect(eventRetentionDays(v)).toBe(v)
    for (const v of [5, -1, 'x', null, undefined, 14]) expect(eventRetentionDays(v)).toBe(DEFAULT_EVENT_RETENTION_DAYS)
  })

  it('is never shorter than the recordings; 0 means keep until deleted', () => {
    expect(eventRetentionMs(30, 14)).toBe(30 * DAY)
    expect(eventRetentionMs(30, 90)).toBe(90 * DAY)
    expect(eventRetentionMs(90, 7)).toBe(90 * DAY)
    expect(eventRetentionMs(0, 90)).toBeUndefined()
  })

  function storeWithEvents() {
    const store = new MemStore() as MemStore & { deleteEvents?(runId: string): number }
    store.deleteEvents = (runId) => {
      const n = store.eventLog.get(runId)?.length ?? 0
      store.eventLog.delete(runId)
      return n
    }
    const runs = store.repo<Row>('runs')
    const mk = (id: string, state: RunState, endedAt: number) => {
      runs.put({ id, chatId: 'c-' + id, state, startedAt: endedAt - 1000, endedAt })
      store.appendEvent({ runId: id, chatId: 'c-' + id, seq: 1, at: endedAt, type: 'run.state', state } as RunEvent)
    }
    const now = 1000 * DAY
    mk('old', 'done', now - 100 * DAY)
    mk('recent', 'done', now - 10 * DAY)
    mk('old-running', 'running', now - 100 * DAY)
    mk('old-live', 'done', now - 100 * DAY)
    return { store, now }
  }

  it('prunes the events of old FINISHED runs only; run rows stay; live runs are untouched', () => {
    const { store, now } = storeWithEvents()
    const pruned = sweepEvents(store, { retentionMs: 90 * DAY, now, live: new Set(['old-live']) })
    expect(pruned).toBe(1)
    expect(store.events('old')).toEqual([])
    expect(store.events('recent')).toHaveLength(1)
    expect(store.events('old-running')).toHaveLength(1)
    expect(store.events('old-live')).toHaveLength(1)
    expect(store.repo('runs').get('old')).toBeDefined()
  })

  it('"until I delete it" and a store that cannot delete events do nothing', () => {
    const { store, now } = storeWithEvents()
    expect(sweepEvents(store, { retentionMs: undefined, now })).toBe(0)
    expect(store.events('old')).toHaveLength(1)
    const plain = new MemStore()
    plain.repo<Row>('runs').put({ id: 'r', chatId: 'c', state: 'done', startedAt: 1, endedAt: 2 })
    expect(sweepEvents(plain, { retentionMs: DAY, now })).toBe(0)
  })

  it('a second sweep has nothing more to do', () => {
    const { store, now } = storeWithEvents()
    expect(sweepEvents(store, { retentionMs: 90 * DAY, now })).toBe(2)
    expect(sweepEvents(store, { retentionMs: 90 * DAY, now })).toBe(0)
  })
})

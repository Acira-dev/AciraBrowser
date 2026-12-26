// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-6 (N3): chats.fork. A fork is a NEW chat that copies the conversation (the whole chat, or up to and including a message) and nothing that grants power:
// no run, event, recording, approval, grant, task card, rule, page claim, pending question or queue. The parent is untouched and may be deleted later.
import { afterEach, describe, expect, it } from 'vitest'
import type { RunEvent, RunState } from '../../src/contracts'
import { createChatsIpc } from '../../src/core/chats-ipc'
import { type Harness, makeHarness, MemStore, scriptedModel } from './helpers'

type Row = Record<string, unknown> & { id: string }
type Summary = { id: string; title: string; forkOf?: string; forkOfTitle?: string; forkedAt?: number }
const TABLES_THAT_GRANT = ['runs', 'events', 'approvals', 'rules', 'rule_revisions', 'grants', 'mcp_leases', 'memories', 'frames', 'quarantine_cases', 'fact_rules'] as const

function setup(opts: { live?: string[] } = {}) {
  const store = new MemStore()
  const chats = store.repo<Row>('chats')
  const runs = store.repo<Row>('runs')
  const messages = store.repo<Row>('messages')
  const turn = (chatId: string, i: number, role: string, text: string, extra: Record<string, unknown> = {}) =>
    messages.put({ id: `m-${chatId}-${i}`, chatId, runId: 'run-' + chatId, role, ord: i, createdAt: 5 + i, ui: { id: `m-${chatId}-${i}`, role, parts: [{ type: 'text', text }], ...extra } })
  chats.put({ id: 'c1', title: 'Compare flights', createdAt: 1, updatedAt: 100, homeProfileId: 'prof-a' })
  runs.put({ id: 'run-c1', chatId: 'c1', state: 'done', startedAt: 10, endedAt: 20, homeProfileId: 'prof-a' })
  turn('c1', 0, 'user', 'Find me a cheap flight to Lisbon')
  turn('c1', 1, 'assistant', 'The TAP flight at 89 euros is the cheapest.')
  turn('c1', 2, 'user', 'Book it')
  turn('c1', 3, 'assistant', 'I need your approval to pay.')
  store.appendEvent({ runId: 'run-c1', chatId: 'c1', seq: 1, at: 11, type: 'step', step: { workerId: 'root', tool: 'act', kind: 'click', profile: { profileId: 'prof-a', label: 'A', name: 'P', home: true }, summary: 'Clicked Search', delivery: 'done' } } as unknown as RunEvent)
  store.repo<Row>('approvals').put({ id: 'ap1', runId: 'run-c1', chatId: 'c1', state: 'approved' })
  store.repo<Row>('rules').put({ id: 'r1', scope: 'task', runId: 'run-c1' })
  chats.put({ id: 'c-other', title: 'Other profile chat', createdAt: 1, updatedAt: 50, homeProfileId: 'prof-b' })
  turn('c-other', 0, 'user', 'private')
  const deleted: string[] = []
  const runtime = {
    listRuns: () => (opts.live ?? []).map((chatId) => ({ runId: 'run-' + chatId, chatId, state: 'running' as RunState })),
    attach: () => () => undefined,
    deleteChat: (id: string) => deleted.push(id),
    tabClaim: () => undefined,
  }
  let tick = 1000
  const ipc = createChatsIpc({ store, runtime: runtime as never, listTabs: async () => [], scrub: (t) => t, now: () => ++tick })
  const rowsOf = (chatId: string) => messages.list({ chatId }).filter((m) => m.chatId === chatId).sort((a, b) => (a.ord as number) - (b.ord as number))
  const counts = () => Object.fromEntries(TABLES_THAT_GRANT.map((t) => [t, store.repo<Row>(t).list().length + (t === 'events' ? store.events('run-c1').length : 0)]))
  return { store, chats, runs, messages, ipc, turn, rowsOf, counts, deleted }
}

const A = { profileId: 'prof-a' }
const textOf = (row: Row) => ((row.ui as { parts: Array<{ text?: string }> }).parts[0]?.text ?? '')

describe('chats.fork: the conversation, nothing else', () => {
  it('copies the whole chat in order with new ids, the parent untouched', async () => {
    const { ipc, rowsOf, chats } = setup()
    const before = JSON.stringify(rowsOf('c1'))
    const out = (await ipc['chats.fork']({ chatId: 'c1' }, A)) as { chatId: string }
    expect(out.chatId).toMatch(/^[0-9a-f-]{36}$/)
    const copy = rowsOf(out.chatId)
    expect(copy.map(textOf)).toEqual(rowsOf('c1').map(textOf))
    expect(copy.map((m) => m.ord)).toEqual([0, 1, 2, 3])
    expect(copy.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    // new ids everywhere (an id shared with the parent would overwrite the parent's message), the ui message id follows the row id
    const parentIds = new Set(rowsOf('c1').map((m) => m.id))
    for (const m of copy) {
      expect(parentIds.has(m.id)).toBe(false)
      expect((m.ui as { id: string }).id).toBe(m.id)
      expect(m.runId).toBeUndefined() // recordings and replays stay with the parent
      expect(m.partial).toBeUndefined()
    }
    expect(copy.map((m) => m.createdAt)).toEqual([5, 6, 7, 8])
    expect(JSON.stringify(rowsOf('c1'))).toBe(before)
    const fork = chats.get(out.chatId) as Row
    expect(fork).toMatchObject({ title: 'Compare flights', forkOf: 'c1', forkOfTitle: 'Compare flights', homeProfileId: 'prof-a' })
    expect(typeof fork.forkedAt).toBe('number')
    expect(chats.get('c1')).toMatchObject({ title: 'Compare flights', updatedAt: 100 })
  })

  it('"Fork from here": up to and including that message (by its message id); an unknown or empty id is refused and nothing is made', async () => {
    const { ipc, rowsOf, chats } = setup()
    const out = (await ipc['chats.fork']({ chatId: 'c1', uptoMessageId: 'm-c1-1' }, A)) as { chatId: string }
    expect(rowsOf(out.chatId).map(textOf)).toEqual(['Find me a cheap flight to Lisbon', 'The TAP flight at 89 euros is the cheapest.'])
    const made = chats.list().length
    await expect(ipc['chats.fork']({ chatId: 'c1', uptoMessageId: 'nope' }, A)).rejects.toThrow(/not_found/)
    await expect(ipc['chats.fork']({ chatId: 'c1', uptoMessageId: '' }, A)).rejects.toThrow(/invalid_args/)
    await expect(ipc['chats.fork']({ chatId: 'c1', uptoMessageId: 7 }, A)).rejects.toThrow(/invalid_args/)
    expect(chats.list().length).toBe(made)
  })

  it('copies no run, event, approval, rule, grant or recording: the fork has no power of its own', async () => {
    const { ipc, counts, runs, store, rowsOf } = setup()
    const before = counts()
    expect(before.approvals).toBe(1)
    const out = (await ipc['chats.fork']({ chatId: 'c1' }, A)) as { chatId: string }
    expect(counts()).toEqual(before)
    expect(runs.list({ chatId: out.chatId })).toEqual([])
    expect(store.repo<Row>('approvals').list().filter((a) => a.chatId === out.chatId)).toEqual([])
    const got = (await ipc['chats.get']({ chatId: out.chatId }, A)) as { chat: Row; messages: unknown[]; events: unknown[]; activeRunId?: string }
    expect(got.events).toEqual([])
    expect(got.activeRunId).toBeUndefined()
    expect(got.messages).toHaveLength(4)
    expect(got.chat.forkOf).toBe('c1')
    expect(rowsOf('c1')).toHaveLength(4)
  })

  it('a second fork of the same chat is "Title 2", then "Title 3"; a deleted fork frees its number; a fork of a fork starts from its own title', async () => {
    const { ipc, chats } = setup()
    const f1 = ((await ipc['chats.fork']({ chatId: 'c1' }, A)) as { chatId: string }).chatId
    const f2 = ((await ipc['chats.fork']({ chatId: 'c1' }, A)) as { chatId: string }).chatId
    const f3 = ((await ipc['chats.fork']({ chatId: 'c1' }, A)) as { chatId: string }).chatId
    expect([f1, f2, f3].map((id) => chats.get(id)?.title)).toEqual(['Compare flights', 'Compare flights 2', 'Compare flights 3'])
    await ipc['chats.delete']({ chatId: f2 }, A)
    const f4 = ((await ipc['chats.fork']({ chatId: 'c1' }, A)) as { chatId: string }).chatId
    expect(chats.get(f4)?.title).toBe('Compare flights 2')
    const ff = ((await ipc['chats.fork']({ chatId: f3 }, A)) as { chatId: string }).chatId
    expect(chats.get(ff)).toMatchObject({ title: 'Compare flights 3', forkOf: f3 })
    // a title at the 120 limit keeps room for the number
    chats.put({ id: 'long', title: 'x'.repeat(120), createdAt: 1, updatedAt: 1 })
    const l1 = ((await ipc['chats.fork']({ chatId: 'long' })) as { chatId: string }).chatId
    const l2 = ((await ipc['chats.fork']({ chatId: 'long' })) as { chatId: string }).chatId
    expect(chats.get(l1)?.title).toHaveLength(120)
    expect(chats.get(l2)?.title).toHaveLength(120)
    expect(String(chats.get(l2)?.title).endsWith(' 2')).toBe(true)
  })

  it('stays inside the asking profile: another profile\'s chat does not exist; the fork keeps the source\'s home profile', async () => {
    const { ipc, chats } = setup()
    await expect(ipc['chats.fork']({ chatId: 'c-other' }, A)).rejects.toThrow(/not_found/)
    await expect(ipc['chats.fork']({ chatId: 'missing' }, A)).rejects.toThrow(/not_found/)
    await expect(ipc['chats.fork']({}, A)).rejects.toThrow(/not_found/)
    const f = ((await ipc['chats.fork']({ chatId: 'c1' }, A)) as { chatId: string }).chatId
    expect(chats.get(f)?.homeProfileId).toBe('prof-a')
    // the fork is the asking profile's chat: the other profile does not see it
    const mine = (await ipc['chats.list'](undefined, { profileId: 'prof-b' })) as Summary[]
    expect(mine.map((c) => c.id)).not.toContain(f)
    // a source with no recorded profile at all: the fork belongs to the asking profile
    chats.put({ id: 'legacy', title: 'Old chat', createdAt: 1, updatedAt: 1 })
    const g = ((await ipc['chats.fork']({ chatId: 'legacy' }, A)) as { chatId: string }).chatId
    expect(chats.get(g)?.homeProfileId).toBe('prof-a')
  })

  it('an imported (read-only) chat cannot be forked: its text must never become model history', async () => {
    const { ipc, chats, turn } = setup()
    chats.put({ id: 'imp', title: 'From Claude Code', createdAt: 1, updatedAt: 1, readOnly: true, aiHistoryImport: { source: 'claude-code' } })
    turn('imp', 0, 'user', 'old session text')
    const made = chats.list().length
    await expect(ipc['chats.fork']({ chatId: 'imp' })).rejects.toThrow(/read_only/)
    expect(chats.list().length).toBe(made)
  })

  it('a live run\'s mid-turn save is not part of the conversation yet (the same rows chats.get shows)', async () => {
    const { ipc, rowsOf, messages } = setup({ live: ['c1'] })
    messages.put({ id: 'm-c1-part', chatId: 'c1', runId: 'run-c1', role: 'assistant', ord: 4, createdAt: 9, partial: true, ui: { id: 'm-c1-part', role: 'assistant', parts: [{ type: 'text', text: 'half an answ' }] } })
    const f = ((await ipc['chats.fork']({ chatId: 'c1' }, A)) as { chatId: string }).chatId
    expect(rowsOf(f).map(textOf)).not.toContain('half an answ')
    expect(rowsOf(f)).toHaveLength(4)
  })

  it('the copy is deep: the "not the person\'s words" mark of an external agent travels, and the copies share nothing with the parent', async () => {
    const { ipc, rowsOf, messages } = setup()
    messages.put({ id: 'm-c1-ext', chatId: 'c1', runId: 'run-c1', role: 'user', ord: 4, createdAt: 9, ui: { id: 'm-c1-ext', role: 'user', parts: [{ type: 'text', text: 'task from an agent' }], metadata: { aciraUntrustedSource: 'external_agent' } } })
    const f = ((await ipc['chats.fork']({ chatId: 'c1' }, A)) as { chatId: string }).chatId
    const copy = rowsOf(f).at(-1) as Row
    expect((copy.ui as { metadata: unknown }).metadata).toEqual({ aciraUntrustedSource: 'external_agent' })
    ;((copy.ui as { parts: Array<{ text: string }> }).parts[0] as { text: string }).text = 'changed'
    messages.put(copy)
    expect(textOf(rowsOf('c1').at(-1) as Row)).toBe('task from an agent')
  })

  it('an answer\'s link to the run that wrote it is cut (no steps, replay or Activity of the parent show in the fork); the rest of its metadata stays', async () => {
    const { ipc, rowsOf, messages } = setup()
    messages.put({ id: 'm-c1-a', chatId: 'c1', runId: 'run-c1', role: 'assistant', ord: 4, createdAt: 9, ui: { id: 'm-c1-a', role: 'assistant', parts: [{ type: 'text', text: 'done' }], metadata: { runId: 'run-c1', chatId: 'c1' } } })
    messages.put({ id: 'm-c1-s', chatId: 'c1', runId: 'run-c1', role: 'user', ord: 5, createdAt: 10, ui: { id: 'm-c1-s', role: 'user', parts: [{ type: 'text', text: 'about this' }], metadata: { selection: { preview: 'x', chars: 1, text: 'x' } } } })
    const f = ((await ipc['chats.fork']({ chatId: 'c1' }, A)) as { chatId: string }).chatId
    const [answer, selected] = rowsOf(f).slice(-2) as [Row, Row]
    expect((answer.ui as { metadata?: unknown }).metadata).toBeUndefined()
    expect((selected.ui as { metadata: unknown }).metadata).toEqual({ selection: { preview: 'x', chars: 1, text: 'x' } })
    expect(JSON.stringify(rowsOf(f))).not.toContain('run-c1')
  })

  it('deleting the parent keeps the fork; its forkOf is then a dangling reference with the parent\'s title kept; the list says the fork\'s origin', async () => {
    const { ipc, rowsOf } = setup()
    const f = ((await ipc['chats.fork']({ chatId: 'c1' }, A)) as { chatId: string }).chatId
    const listed = (await ipc['chats.list'](undefined, A)) as Summary[]
    expect(listed.find((c) => c.id === f)).toMatchObject({ forkOf: 'c1', forkOfTitle: 'Compare flights' })
    expect(typeof listed.find((c) => c.id === f)?.forkedAt).toBe('number')
    expect(listed.find((c) => c.id === 'c1')?.forkOf).toBeUndefined()
    await ipc['chats.delete']({ chatId: 'c1' }, A)
    const after = (await ipc['chats.list'](undefined, A)) as Summary[]
    expect(after.map((c) => c.id)).toContain(f)
    expect(after.map((c) => c.id)).not.toContain('c1')
    expect(after.find((c) => c.id === f)).toMatchObject({ forkOf: 'c1', forkOfTitle: 'Compare flights' })
    expect(rowsOf(f)).toHaveLength(4)
    const got = (await ipc['chats.get']({ chatId: f }, A)) as { messages: unknown[] }
    expect(got.messages).toHaveLength(4)
  })

  it('renaming the fork or the parent does not break the link', async () => {
    const { ipc, chats } = setup()
    const f = ((await ipc['chats.fork']({ chatId: 'c1' }, A)) as { chatId: string }).chatId
    await ipc['chats.rename']({ chatId: f, title: 'Cheaper route' }, A)
    expect(chats.get(f)).toMatchObject({ title: 'Cheaper route', forkOf: 'c1', forkOfTitle: 'Compare flights' })
  })
})

describe('a fork in the runtime', () => {
  let hs: Harness[] = []
  afterEach(async () => {
    for (const h of hs) await h.rt.dispose()
    hs = []
  })

  it('continues with the copied conversation as history, starts with no rules or approvals, and stays a fork after a task runs in it', async () => {
    const { model, calls } = scriptedModel([{ text: 'Parent answer: the TAP flight.' }, { text: 'Fork answer.' }])
    const h = makeHarness({ model })
    hs.push(h)
    const parent = await h.rt.send({ chatId: 'parent', text: 'Find the cheapest flight to Lisbon' })
    await h.rt.idle()
    const ipc = createChatsIpc({ store: h.store, runtime: h.rt as never, listTabs: async () => [], scrub: (t) => t })
    const before = { approvals: h.store.repo('approvals').list().length, rules: h.store.repo('rules').list().length, grants: h.store.repo('grants').list().length }
    const { chatId } = (await ipc['chats.fork']({ chatId: 'parent' })) as { chatId: string }
    const forked = (await ipc['chats.get']({ chatId })) as { messages: Array<{ parts: Array<{ text?: string }> }>; events: unknown[] }
    expect(forked.messages.length).toBeGreaterThanOrEqual(2)
    expect(forked.events).toEqual([])
    // nothing that grants power was made by forking
    expect({ approvals: h.store.repo('approvals').list().length, rules: h.store.repo('rules').list().length, grants: h.store.repo('grants').list().length }).toEqual(before)
    expect(h.store.repo<Row>('runs').list().filter((r) => r.chatId === chatId)).toEqual([])

    const second = await h.rt.send({ chatId, text: 'Now only direct flights' })
    await h.rt.idle()
    // the model read the conversation it was forked from
    const prompt = JSON.stringify(calls.at(-1)?.prompt)
    expect(prompt).toContain('Find the cheapest flight to Lisbon')
    expect(prompt).toContain('Parent answer: the TAP flight.')
    expect(prompt).toContain('Now only direct flights')
    // the fork's task is its own: no carried task rules, its own run, its own events; the parent has only its first run
    expect(h.runObj(second.runId).carried).toBeUndefined()
    expect(h.store.repo<Row>('runs').list().filter((r) => r.chatId === chatId).map((r) => r.id)).toEqual([second.runId])
    expect(h.store.repo<Row>('runs').list().filter((r) => r.chatId === 'parent').map((r) => r.id)).toEqual([parent.runId])
    const after = (await ipc['chats.get']({ chatId })) as { chat: Row; events: Array<{ runId: string }> }
    expect(after.events.every((e) => e.runId === second.runId)).toBe(true)
    // the run rewrote the chat row: it must still say it is a fork
    expect(after.chat).toMatchObject({ forkOf: 'parent' })
    expect(typeof after.chat.forkedAt).toBe('number')
    // and the parent was not changed by the fork's task
    const parentMessages = ((await ipc['chats.get']({ chatId: 'parent' })) as { messages: unknown[] }).messages
    expect(JSON.stringify(parentMessages)).not.toContain('Now only direct flights')
  })
})

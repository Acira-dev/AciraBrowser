// SPDX-License-Identifier: AGPL-3.0-only
// B15: the chat's own choice (how careful, which model) lives WITH the chat: `chats.get` hands over what the person's last send in it was made with, so a view that knows nothing (a restart, a reload,
// a second window, the full page after the side panel) opens it with that and not with the default. Read only comes back as Read only; a chat that never ran has none.
import { describe, expect, it } from 'vitest'
import { createChatsIpc } from '../../src/core/chats-ipc'
import { MemStore } from './helpers'

function setup() {
  const store = new MemStore()
  const chats = store.repo<Record<string, unknown> & { id: string }>('chats')
  const runs = store.repo<Record<string, unknown> & { id: string }>('runs')
  chats.put({ id: 'c', title: 'Chat', createdAt: 1, updatedAt: 2 })
  const runtime = { listRuns: () => [], attach: () => () => undefined, deleteChat: () => undefined, tabClaim: () => undefined }
  const ipc = createChatsIpc({ store, runtime: runtime as never, listTabs: async () => [], scrub: (t) => t, now: () => 99 })
  const run = (id: string, startedAt: number, over: Record<string, unknown>) => runs.put({ id, chatId: 'c', state: 'done', startedAt, endedAt: startedAt + 1, principal: { kind: 'agent', chatId: 'c' }, ...over })
  return { ipc, run, chats }
}

describe('chats.get hands over the chat\'s own choice', () => {
  it('Read only and the chosen model come back with the chat, from its latest own run', async () => {
    const { ipc, run } = setup()
    run('r1', 10, { posture: 'skip_confirmations', providerId: 'p1', modelId: 'm1' })
    run('r2', 20, { posture: 'read_only', providerId: 'p2', modelId: 'm2', effort: 'high' })
    const got = (await ipc['chats.get']({ chatId: 'c' })) as { care?: Record<string, string> }
    expect(got.care).toEqual({ posture: 'read_only', providerId: 'p2', modelId: 'm2', effort: 'high' })
  })
  it('a chat that never ran has none, and runs of a schedule or an outside agent are not the chat\'s choice', async () => {
    const { ipc, run } = setup()
    expect(((await ipc['chats.get']({ chatId: 'c' })) as { care?: unknown }).care).toBeUndefined()
    run('r1', 10, { posture: 'skip_confirmations', principal: { kind: 'schedule', scheduleId: 's' } })
    run('r2', 11, { posture: 'skip_confirmations', principal: { kind: 'mcp', pairingId: 'x', client: 'y' } })
    expect(((await ipc['chats.get']({ chatId: 'c' })) as { care?: unknown }).care).toBeUndefined()
    run('r3', 12, { posture: 'ask_first' })
    expect(((await ipc['chats.get']({ chatId: 'c' })) as { care?: { posture: string } }).care?.posture).toBe('ask_first')
  })
  it('a damaged posture is never handed over', async () => {
    const { ipc, run } = setup()
    run('r1', 10, { posture: 'do_anything' })
    expect(((await ipc['chats.get']({ chatId: 'c' })) as { care?: unknown }).care).toBeUndefined()
  })
})

describe('chats.setCare: the choice is kept with the chat', () => {
  const setup2 = () => {
    const base = setup()
    const store = (base as unknown as { chats: { id: string } }).chats
    return { ...base, store }
  }
  it('writes the three known words only, with a known provider and plain model and level names; the chat row changes nothing else', async () => {
    const { ipc, chats } = setup2()
    const before = (chats as unknown as { get(id: string): Record<string, unknown> }).get('c')
    await expect(ipc['chats.setCare']({ chatId: 'c', posture: 'do_anything' })).rejects.toThrow(/invalid/)
    expect(await ipc['chats.setCare']({ chatId: 'c', posture: 'read_only' })).toEqual({ ok: true })
    const row = (chats as unknown as { get(id: string): Record<string, unknown> }).get('c')
    expect(row).toMatchObject({ title: before.title, updatedAt: before.updatedAt, care: { posture: 'read_only' } })
    expect((row.care as Record<string, unknown>).providerId).toBeUndefined() // no provider named: none kept
  })
  it('a provider the profile does not have, or a model with odd characters, is not kept; the posture still is', async () => {
    const { ipc, chats } = setup2()
    await ipc['chats.setCare']({ chatId: 'c', posture: 'ask_first', providerId: 'nobody', modelId: 'gpt-5', effort: 'high' })
    expect((chats as unknown as { get(id: string): { care: Record<string, unknown> } }).get('c').care).toMatchObject({ posture: 'ask_first' })
    expect((chats as unknown as { get(id: string): { care: Record<string, unknown> } }).get('c').care.providerId).toBeUndefined()
    expect((chats as unknown as { get(id: string): { care: Record<string, unknown> } }).get('c').care.modelId).toBeUndefined()
  })
  it('the chat\'s own field comes first, then the last own run; an unknown chat and another profile\'s chat answer not_found', async () => {
    const { ipc, run } = setup2()
    run('r1', 10, { posture: 'skip_confirmations' })
    expect(((await ipc['chats.get']({ chatId: 'c' })) as { care: { posture: string } }).care.posture).toBe('skip_confirmations')
    await ipc['chats.setCare']({ chatId: 'c', posture: 'read_only' })
    expect(((await ipc['chats.get']({ chatId: 'c' })) as { care: { posture: string } }).care.posture).toBe('read_only')
    await expect(ipc['chats.setCare']({ chatId: 'nope', posture: 'read_only' })).rejects.toThrow(/not_found/)
  })
})

describe('a skill\'s run is never the chat\'s own choice (red team CC-1)', () => {
  it('careOf passes over runs started by a skill: a chat whose last own send was Read only stays Read only after a skill ran in it at Ask first', async () => {
    const { ipc, run } = setup()
    run('r1', 10, { posture: 'read_only' })
    run('r2', 20, { posture: 'ask_first', fromSkill: true })
    expect(((await ipc['chats.get']({ chatId: 'c' })) as { care: { posture: string } }).care.posture).toBe('read_only')
    run('r3', 30, { posture: 'skip_confirmations' })
    expect(((await ipc['chats.get']({ chatId: 'c' })) as { care: { posture: string } }).care.posture).toBe('skip_confirmations')
  })
  it('a chat with only skill runs has none', async () => {
    const { ipc, run } = setup()
    run('r1', 10, { posture: 'ask_first', fromSkill: true })
    expect(((await ipc['chats.get']({ chatId: 'c' })) as { care?: unknown }).care).toBeUndefined()
  })
})

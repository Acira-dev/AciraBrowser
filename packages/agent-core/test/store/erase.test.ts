// SPDX-License-Identifier: AGPL-3.0-only
// 24 Dec 2026: "Remove profile" says that everything is deleted from this computer, and the agent kept all of it. Two profiles, each with one row of everything the agent keeps per profile and per chat; one is
// removed: nothing of it is left in any table, folder or kept copy, and nothing of the other one is touched. The same for a deleted chat.
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RunEvent } from '../../src/contracts'
import { REPO_TABLES, createStore, type AgentStore } from '../../src/store'
import { undecidedTables, withoutIds } from '../../src/store/erase'

const open: Array<() => void> = []
afterEach(() => { vi.restoreAllMocks(); for (const c of open.splice(0).reverse()) { try { c() } catch { /* closed */ } } })

const box = { available: () => true, encrypt: (s: string) => `box:${s}`, decrypt: (s: string) => s.slice(4) }
const folder = (): string => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'acira-erase-'))
  open.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
const storeAt = (dir: string): AgentStore => {
  const store = createStore({ dir, auditSeal: box as never })
  open.push(() => store.close())
  return store
}

/** One of everything, all carrying the word `W`, for the profile `P`. */
function fill(store: AgentStore, P: string, W: string): { chat: string; run: string } {
  const chat = `chat-${W}`, run = `run_${W}`
  const put = (table: string, row: { id: string } & Record<string, unknown>): void => store.repo(table).put(row)
  put('chats', { id: chat, title: `${W} title`, homeProfileId: P, createdAt: 1, updatedAt: 1 })
  put('runs', { id: run, chatId: chat, homeProfileId: P, state: 'done', title: `${W} title`, startedAt: 1 })
  put('messages', { id: `m-${W}`, chatId: chat, runId: run, ord: 1, ui: { id: `m-${W}`, role: 'user', parts: [{ type: 'text', text: `${W} words` }] } })
  for (const seq of [1, 2]) store.appendEvent({ runId: run, chatId: chat, seq, at: seq, type: 'notice', tpl: `${W}` } as unknown as RunEvent)
  put('approvals', { id: `a-${W}`, runId: run, status: 'approved' })
  put('quarantine_cases', { id: `q-${W}`, runId: run })
  put('content_held', { id: chat, sites: [`${W}.example`], unknown: false, at: 1 })
  put('chat_plans', { id: chat, removed: [`${W}.example`] })
  put('chat_privacy', { id: chat, sources: [W] })
  put('chat_integrity', { id: chat, marks: [W] })
  put('task_ledgers', { id: chat, goal: `${W} goal`, items: [] })
  put('held_sends', { id: `h-${W}`, chatId: chat, text: `${W} held`, at: 1 })
  put('effects', { id: `e-${W}`, runId: run, chatId: chat, profileId: P, label: `${W} order`, state: 'done', at: 1 })
  put('effects', { id: `eu-${W}`, runId: run, chatId: chat, profileId: P, label: `${W} order`, state: 'unknown', at: 1 })
  put('card_uses', { id: `c-${W}`, runId: run, merchant: `${W}.example`, at: 1 })
  put('rules', { id: `r-${W}`, layer: 'user', profileId: P, origin: `https://${W}.example` })
  put('rule_revisions', { id: `rr-${W}`, ruleId: `r-${W}`, revision: 1, rule: { id: `r-${W}`, profileId: P }, at: 1 })
  put('rule_revisions', { id: `rd1-${W}`, ruleId: `gone-${W}`, revision: 1, rule: { id: `gone-${W}`, profileId: P }, at: 1 })
  put('rule_revisions', { id: `rd2-${W}`, ruleId: `gone-${W}`, revision: 2, rule: null, at: 2 })
  put('fact_rules', { id: `f-${W}`, layer: 'user', profileId: P })
  put('schedules', { id: `s-${W}`, profileId: P, prompt: `${W} every day` })
  put('schedule_runs', { id: `sr-${W}`, scheduleId: `s-${W}`, status: 'done', at: 1 })
  put('memories', { id: `mem-${W}`, text: `${W} likes tea`, profileId: P })
  put('skills', { id: `k-${W}`, name: `${W} skill`, profileId: P })
  put('learned_answers', { id: `l-${W}`, type: 'record', profileId: P, site: `${W}.example` })
  put('grants', { id: `g-${W}`, home: { profileId: P }, target: { profileId: 'third' }, sites: [] })
  put('mcp_leases', { id: `le-${W}`, pairingId: `p-${W}`, profile: { profileId: P }, origins: [`https://${W}.example`] })
  put('integrations', { id: `channel-${W}`, kind: 'channel', platform: 'telegram', profileId: P, secret: `${W} token` })
  store.saveFrame(run, 7, Buffer.from(`${W} picture`))
  for (const [root, name] of [['uploads', chat], ['run-outputs', run]] as const) {
    fs.mkdirSync(path.join(store.paths.dir, root, name), { recursive: true })
    fs.writeFileSync(path.join(store.paths.dir, root, name, 'file.txt'), `${W} file`)
  }
  return { chat, run }
}

/** Where a word or an id is still found: table names, and files (the database itself included, read as bytes). */
function where(dir: string, ...needles: string[]): string[] {
  const out: string[] = []
  const has = (t: string): boolean => needles.some((n) => t.includes(n))
  const tables = (file: string): void => {
    const db = new DatabaseSync(file, { readOnly: true })
    for (const t of REPO_TABLES) if (db.prepare(`SELECT * FROM ${t}`).all().some((r) => has(JSON.stringify(r)))) out.push(`${path.basename(file)}:${t}`)
    db.close()
  }
  const walk = (at: string): void => {
    for (const e of fs.readdirSync(at, { withFileTypes: true })) {
      const p = path.join(at, e.name)
      if (e.isDirectory()) { if (has(e.name)) out.push(path.relative(dir, p)); walk(p) }
      else {
        if (p.endsWith('.sqlite')) tables(p)
        if (has(fs.readFileSync(p).toString('latin1'))) out.push(path.relative(dir, p))
      }
    }
  }
  walk(dir)
  return [...new Set(out)].sort()
}
const count = (store: AgentStore, word: string): Record<string, number> =>
  Object.fromEntries(REPO_TABLES.map((t) => [t, store.repo(t).list().filter((r) => JSON.stringify(r).includes(word)).length]))

const A = 'profile-personal'
const B = 'profile-5f2c'

/** The settings that keep something per chat, for both chats. */
function settings(store: AgentStore): void {
  const put = (row: { id: string } & Record<string, unknown>): void => store.repo('settings').put(row)
  put({ id: 'chats.queue', value: { 'chat-KEPT': [{ id: 'q1', text: 'KEPT waits' }], 'chat-GONE': [{ id: 'q2', text: 'GONE waits' }] } })
  put({ id: 'chats.marks', value: { pinned: ['chat-GONE', 'chat-KEPT'], archived: ['chat-GONE'] } })
  put({ id: 'memory.disabledChats', chats: ['chat-KEPT', 'chat-GONE'] })
  put({ id: 'acira.chatTabs', value: { t1: 'chat-GONE', t2: 'chat-KEPT' } })
  put({ id: 'defaultPosture', value: 'ask_first' })
}

describe('a removed profile', () => {
  it('leaves nothing in any table, setting, folder or in the database file, and the other profile is not touched', () => {
    const dir = folder(), store = storeAt(dir)
    fill(store, A, 'KEPT'); fill(store, B, 'GONE'); settings(store)
    const kept = count(store, 'KEPT')
    expect(where(dir, B, 'GONE').length).toBeGreaterThan(25)
    const out = store.eraseProfile(B)
    expect(out).toEqual({ chats: ['chat-GONE'], left: 0 })
    expect(where(dir, B, 'GONE')).toEqual([])
    expect(count(store, 'KEPT')).toEqual(kept)
    expect(store.events('run_KEPT')).toHaveLength(2)
    expect(fs.readFileSync(path.join(dir, 'uploads', 'chat-KEPT', 'file.txt'), 'utf8')).toBe('KEPT file')
    expect(fs.existsSync(store.framePath('run_KEPT', 7))).toBe(true)
    expect(store.repo<any>('settings').get('chats.queue').value).toEqual({ 'chat-KEPT': [{ id: 'q1', text: 'KEPT waits' }] })
    expect(store.repo<any>('settings').get('chats.marks').value).toEqual({ pinned: ['chat-KEPT'], archived: [] })
    expect(store.repo<any>('settings').get('memory.disabledChats')).toEqual({ id: 'memory.disabledChats', chats: ['chat-KEPT'] })
    expect(store.repo<any>('settings').get('defaultPosture').value).toBe('ask_first')
    // the history that stays still proves itself, now and after a restart: removing a profile is not "somebody changed the history"
    expect(store.verifyAuditChain!().state).toBe('ok')
    store.close()
    expect(storeAt(dir).verifyAuditChain!().state).toBe('ok')
  })

  it('every table of the store has a decision (a new table needs one in store/erase.ts)', () => {
    expect(undecidedTables()).toEqual([])
  })

  it('goes from the copies kept beside the database too, and only its part of them', () => {
    const dir = folder(), store = storeAt(dir)
    fill(store, A, 'KEPT'); fill(store, B, 'GONE'); settings(store)
    store.checkpoint()
    fs.mkdirSync(path.join(dir, 'backups'), { recursive: true })
    const copies = [path.join(dir, 'backups', 'agent-v1-20261201T101010101Z.sqlite'), path.join(dir, 'agent.sqlite.newer-v9-1')]
    for (const c of copies) fs.copyFileSync(path.join(dir, 'agent.sqlite'), c)
    store.repo('memories').delete('mem-GONE') // what only a copy still has goes as well
    expect(store.eraseProfile(B).left).toBe(0)
    expect(where(dir, B, 'GONE')).toEqual([])
    for (const c of copies) {
      const db = new DatabaseSync(c, { readOnly: true })
      expect(db.prepare('SELECT id FROM chats').all().map((r) => r.id)).toEqual(['chat-KEPT'])
      expect(db.prepare('SELECT id FROM memories').all().map((r) => r.id)).toEqual(['mem-KEPT'])
      db.close()
    }
  })

  it('cut off in the middle: the next erase finishes it (the rows that name the files are the last to go)', () => {
    const dir = folder()
    let store = storeAt(dir)
    fill(store, A, 'KEPT'); fill(store, B, 'GONE')
    const real = DatabaseSync.prototype.prepare
    vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
      if (sql.startsWith('DELETE FROM memories')) throw new Error('Acira closed here') // the files are gone, half of the rows are deleted in a transaction that never ends
      return real.call(this, sql)
    })
    expect(() => store.eraseProfile(B)).toThrow('Acira closed here')
    vi.restoreAllMocks()
    expect(fs.existsSync(path.join(dir, 'uploads', 'chat-GONE'))).toBe(false)
    expect(store.chatsOfProfile(B)).toEqual(['chat-GONE'])
    store.close()
    store = storeAt(dir)
    expect(store.eraseProfile(B)).toEqual({ chats: ['chat-GONE'], left: 0 })
    expect(where(dir, B, 'GONE')).toEqual([])
    expect(store.repo('chats').list().map((c) => c.id)).toEqual(['chat-KEPT'])
    expect(store.eraseProfile(B)).toEqual({ chats: [], left: 0 }) // and once more does nothing
  })

  it('a folder that could not be removed is reported, and the next erase takes it although no row names it any more', () => {
    const dir = folder(), store = storeAt(dir)
    fill(store, A, 'KEPT'); fill(store, B, 'GONE')
    const real = fs.rmSync
    vi.spyOn(fs, 'rmSync').mockImplementation((target, o) => { if (/GONE/.test(String(target))) throw new Error('EBUSY'); real(target, o) })
    expect(store.eraseProfile(B).left).toBeGreaterThan(0)
    vi.restoreAllMocks()
    expect(where(dir, B, 'GONE').filter((f) => f.includes('sqlite'))).toEqual([])
    expect(store.eraseProfile(B)).toEqual({ chats: [], left: 0 })
    expect(where(dir, B, 'GONE').filter((f) => !f.startsWith('run-outputs'))).toEqual([]) // long results are swept at every start (output-spill.ts sweepAll)
    expect(fs.existsSync(path.join(dir, 'uploads', 'chat-KEPT', 'file.txt'))).toBe(true)
    expect(fs.existsSync(store.framePath('run_KEPT', 7))).toBe(true)
  })

  it('its pictures in another profile\'s task go, that task\'s own stay; what names no profile stays', () => {
    const dir = folder(), store = storeAt(dir)
    fill(store, A, 'KEPT')
    store.saveFrame('run_KEPT', 8, Buffer.from('a page of the other account'))
    store.repo<any>('frames').put({ ...store.repo<any>('frames').get('run_KEPT:8'), profile: { profileId: B } })
    store.repo('chats').put({ id: 'nobody', title: 'no profile recorded', createdAt: 1, updatedAt: 1 } as never)
    store.repo('memories').put({ id: 'mem-all', text: 'for the whole browser' } as never)
    store.repo('grants').put({ id: 'g-on', home: { profileId: A }, target: { profileId: B } } as never)
    expect(store.eraseProfile(B)).toEqual({ chats: [], left: 0 })
    expect(store.repo('frames').list().map((f) => f.id)).toEqual(['run_KEPT:7'])
    expect(fs.existsSync(store.framePath('run_KEPT', 8))).toBe(false)
    expect(fs.existsSync(store.framePath('run_KEPT', 7))).toBe(true)
    expect([store.repo('chats').get('nobody'), store.repo('memories').get('mem-all')].every(Boolean)).toBe(true)
    expect(store.repo('grants').list().map((g) => g.id)).toEqual(['g-KEPT'])
  })

  it('an older chat that names its profile only on its run goes with that profile; a damaged row stops nothing', () => {
    const dir = folder(), store = storeAt(dir)
    fill(store, A, 'KEPT'); fill(store, B, 'GONE')
    store.repo<any>('chats').put({ id: 'chat-GONE', title: 'GONE title', createdAt: 1, updatedAt: 1 })
    store.close()
    const db = new DatabaseSync(path.join(dir, 'agent.sqlite'))
    db.exec("INSERT INTO memories (id, data, updated_at) VALUES ('torn', '{\"text\":', 1)")
    db.close()
    const again = storeAt(dir)
    expect(again.eraseProfile(B)).toEqual({ chats: ['chat-GONE'], left: 0 })
    expect(where(dir, B, 'GONE')).toEqual([])
  })

  it('an old chat that two profiles worked in is the latest one\'s, whole; when the earlier one is removed, only the turns of its own runs go', () => {
    const mixed = (): AgentStore => {
      const store = storeAt(folder())
      store.repo('chats').put({ id: 'mixed', title: 'from before a chat named its profile', createdAt: 1, updatedAt: 1 } as never)
      for (const [run, P, at] of [['run_first', A, 1], ['run_last', B, 2]] as const) {
        store.repo('runs').put({ id: run, chatId: 'mixed', homeProfileId: P, state: 'done', startedAt: at } as never)
        store.repo('messages').put({ id: `m-${run}`, chatId: 'mixed', runId: run, ord: at } as never)
      }
      return store
    }
    const latest = mixed()
    expect(latest.eraseProfile(B)).toEqual({ chats: ['mixed'], left: 0 })
    expect([latest.repo('chats').list(), latest.repo('runs').list(), latest.repo('messages').list()]).toEqual([[], [], []])
    const earlier = mixed()
    expect(earlier.eraseProfile(A)).toEqual({ chats: [], left: 0 })
    expect([earlier.repo('chats').list(), earlier.repo('runs').list(), earlier.repo('messages').list()].map((l) => l.map((r) => r.id))).toEqual([['mixed'], ['run_last'], ['m-run_last']])
  })

  it('a schedule\'s run that names no profile and whose schedule is gone is not taken for the removed profile\'s', () => {
    const store = storeAt(folder())
    fill(store, B, 'GONE')
    store.repo('schedule_runs').put({ id: 'sr-alone', scheduleId: 's-deleted-long-ago', status: 'missed', dueAt: 1 } as never)
    store.eraseProfile(B)
    expect(store.repo('schedule_runs').list().map((r) => r.id)).toEqual(['sr-alone'])
  })

  it('the first profile\'s older skills, which name no profile, go with the first profile only', () => {
    const store = storeAt(folder())
    store.repo('skills').put({ id: 'old', name: 'from before skills had a profile' } as never)
    store.eraseProfile(B)
    expect(store.repo('skills').list()).toHaveLength(1)
    store.eraseProfile(A)
    expect(store.repo('skills').list()).toHaveLength(0)
  })
})

describe('a deleted chat', () => {
  it('leaves nothing under its id either; the profile\'s own things stay, and so does the guard against doing an unfinished step twice', () => {
    const dir = folder(), store = storeAt(dir)
    fill(store, A, 'KEPT'); fill(store, A, 'GONE'); settings(store)
    expect(store.eraseChats(['chat-GONE'])).toEqual({ chats: ['chat-GONE'], left: 0 })
    const left = Object.entries(count(store, 'chat-GONE')).filter(([, n]) => n > 0)
    expect(left).toEqual([['settings', 1], ['effects', 1]]) // the panel's own tab map (it takes its entry out itself) and the step whose outcome is unknown
    expect(store.repo<any>('effects').list().map((e) => e.id).sort()).toEqual(['e-KEPT', 'eu-GONE', 'eu-KEPT'])
    expect(store.repo<any>('settings').get('chats.queue').value).toEqual({ 'chat-KEPT': [{ id: 'q1', text: 'KEPT waits' }] })
    for (const [t, id] of [['memories', 'mem-GONE'], ['rules', 'r-GONE'], ['schedules', 's-GONE'], ['skills', 'k-GONE'], ['card_uses', 'c-GONE']] as const) expect(store.repo(t).get(id), t).toBeTruthy()
    expect(fs.existsSync(path.join(dir, 'uploads', 'chat-GONE'))).toBe(false)
    expect(store.verifyAuditChain!().state).toBe('ok')
  })
})

describe('withoutIds', () => {
  it('takes out what is kept under an id and leaves the rest as it is, the same object when nothing was', () => {
    const gone = new Set(['c1'])
    const same = { a: [1, 'c2'], b: { c2: true } }
    expect(withoutIds(same, gone)).toBe(same)
    expect(withoutIds({ c1: 'x', keep: ['c1', 'c2'], list: [{ chatId: 'c1', text: 't' }, { chatId: 'c2' }], tab: 'c1', words: 'about c1' }, gone)).toEqual({ keep: ['c2'], list: [{ chatId: 'c2' }], words: 'about c1' })
  })
})

// SPDX-License-Identifier: AGPL-3.0-only
// R101 S2 (R2): the history carries a hash chain; a changed, removed or added event is found; a history written before the chain existed is simply not covered.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GENESIS, linkHash, nextLink, sha, verifyRun, type ChainRow } from '../../src/audit/chain'
import type { RunEvent } from '../../src/contracts'
import { createStore, type AgentStore } from '../../src/store'

let dir: string
let open: AgentStore[] = []
let clock = 1_000_000
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acira-chain-'))
  open = []
  clock = 1_000_000
})
afterEach(() => {
  for (const s of open) s.close()
  fs.rmSync(dir, { recursive: true, force: true })
})
const make = (): AgentStore => {
  const s = createStore({ dir, now: () => clock })
  open.push(s)
  return s
}
const ev = (runId: string, seq: number, extra: Record<string, unknown> = {}): RunEvent => ({ runId, chatId: 'c1', seq, at: 1000 + seq, type: 'run.state', state: 'running', ...extra }) as RunEvent
const raw = (store: AgentStore, sql: string, ...args: Array<string | number>): unknown => {
  const db = new DatabaseSync(store.paths.dbFile)
  try {
    const st = db.prepare(sql)
    return /^select/i.test(sql) ? st.all(...args) : st.run(...args)
  } finally {
    db.close()
  }
}
/** The same store, asked again after the 15 s of memory. */
const check = (s: AgentStore) => {
  clock += 20_000
  return s.verifyAuditChain!()
}

describe('writing', () => {
  it('every event gets a link: numbered per run, each holding the hash of the one before', () => {
    const s = make()
    for (let i = 1; i <= 3; i++) s.appendEvent(ev('r1', i))
    s.appendEvent(ev('r2', 1))
    const rows = (raw(s, "SELECT data FROM audit_chain WHERE run_id = 'r1' ORDER BY seq") as Array<{ data: string }>).map((r) => JSON.parse(r.data) as ChainRow)
    expect(rows.map((r) => r.seq)).toEqual([1, 2, 3])
    expect(rows[0]?.prev).toBe(GENESIS)
    expect(rows[1]?.prev).toBe(rows[0]?.hash)
    expect(rows[2]?.prev).toBe(rows[1]?.hash)
    const stored = (raw(s, "SELECT data FROM events WHERE id = 'r1:2'") as Array<{ data: string }>)[0]!.data
    expect(rows[1]?.digest).toBe(sha(stored))
    expect(rows[1]?.hash).toBe(linkHash(rows[1]!.prev, 2, 'r1:2', sha(stored)))
    expect((raw(s, "SELECT COUNT(*) AS n FROM audit_chain WHERE run_id = 'r2'") as Array<{ n: number }>)[0]?.n).toBe(1)
  })
  it('a second process (or a restart) continues the chain where it ended', () => {
    const s = make()
    s.appendEvent(ev('r1', 1))
    s.close()
    open = []
    const again = make()
    again.appendEvent(ev('r1', 2))
    expect(check(again)).toMatchObject({ state: 'ok', covered: 1, brokenCount: 0 })
  })
  it('an event written again (the same step amended) is one more link, and the history still checks out', () => {
    const s = make()
    s.appendEvent(ev('r1', 1))
    s.appendEvent(ev('r1', 2, { state: 'running' }))
    s.appendEvent(ev('r1', 2, { state: 'awaiting_approval' }))
    s.appendEvent(ev('r1', 3))
    expect(check(s)).toMatchObject({ state: 'ok' })
  })
})

describe('checking', () => {
  const written = (): AgentStore => {
    const s = make()
    for (let i = 1; i <= 4; i++) s.appendEvent(ev('r1', i))
    for (let i = 1; i <= 2; i++) s.appendEvent(ev('r2', i))
    return s
  }
  it('an untouched history is ok and says since when it is covered', () => {
    const s = written()
    expect(check(s)).toEqual({ state: 'ok', covered: 2, broken: [], brokenCount: 0, since: 1_000_000 })
  })
  it('nothing written yet: none', () => {
    expect(make().verifyAuditChain!()).toMatchObject({ state: 'none', covered: 0 })
  })
  it('a changed event is found, and only that session', () => {
    const s = written()
    raw(s, `UPDATE events SET data = json_set(data, '$.state', 'done') WHERE id = 'r1:2'`)
    expect(check(s)).toMatchObject({ state: 'broken', brokenCount: 1, broken: [{ runId: 'r1', why: 'edited' }] })
  })
  it('a removed event is found', () => {
    const s = written()
    raw(s, "DELETE FROM events WHERE id = 'r2:1'")
    expect(check(s)).toMatchObject({ state: 'broken', broken: [{ runId: 'r2', why: 'removed' }] })
  })
  it('an event slipped into the history is found', () => {
    const s = written()
    raw(s, "INSERT INTO events (id, data, run_id, seq, created_at, updated_at) VALUES ('r1:9', '{\"runId\":\"r1\",\"seq\":9,\"type\":\"run.state\"}', 'r1', 9, 5, 5)")
    expect(check(s)).toMatchObject({ state: 'broken', broken: [{ runId: 'r1', why: 'added' }] })
  })
  it('a link taken out, or a digest rewritten to fit an edit, is found', () => {
    const s = written()
    raw(s, "DELETE FROM audit_chain WHERE id = 'r1#2'")
    expect(check(s)).toMatchObject({ state: 'broken', broken: [{ runId: 'r1', why: 'link' }] })
  })
  it('a digest rewritten to match an edited event still breaks the chain (the hash no longer fits)', () => {
    const s = written()
    raw(s, `UPDATE events SET data = json_set(data, '$.state', 'done') WHERE id = 'r1:3'`)
    const stored = (raw(s, "SELECT data FROM events WHERE id = 'r1:3'") as Array<{ data: string }>)[0]!.data
    raw(s, `UPDATE audit_chain SET data = json_set(data, '$.digest', '${sha(stored)}') WHERE id = 'r1#3'`)
    expect(check(s)).toMatchObject({ state: 'broken', broken: [{ runId: 'r1', why: 'link' }] })
  })
  it('the result is remembered for a few seconds, then looked at again', () => {
    const s = written()
    expect(check(s).state).toBe('ok')
    raw(s, `UPDATE events SET data = json_set(data, '$.state', 'done') WHERE id = 'r1:2'`)
    expect(s.verifyAuditChain!().state).toBe('ok')
    expect(check(s).state).toBe('broken')
  })
})

describe('a history that began before the chain', () => {
  it('events written before it are not covered and not flagged; the ones after are', () => {
    const s = make()
    // an old row: written by an older build, no link
    raw(s, "INSERT INTO events (id, data, run_id, seq, created_at, updated_at) VALUES ('old:1', '{\"runId\":\"old\",\"seq\":1}', 'old', 1, 5, 5)")
    raw(s, "INSERT INTO events (id, data, run_id, seq, created_at, updated_at) VALUES ('r1:1', '{\"runId\":\"r1\",\"seq\":1}', 'r1', 1, 5, 5)")
    expect(check(s)).toMatchObject({ state: 'none' })
    // the same run continues after the upgrade
    s.appendEvent(ev('r1', 2))
    s.appendEvent(ev('r1', 3))
    expect(check(s)).toMatchObject({ state: 'ok', covered: 1 })
    raw(s, `UPDATE events SET data = json_set(data, '$.type', 'x') WHERE id = 'r1:3'`)
    expect(check(s)).toMatchObject({ state: 'broken', broken: [{ runId: 'r1', why: 'edited' }] })
  })
})

describe('removing a history on purpose', () => {
  it('deleting a run or its step detail removes its links too: no false alarm', () => {
    const s = make()
    for (let i = 1; i <= 3; i++) s.appendEvent(ev('r1', i))
    for (let i = 1; i <= 3; i++) s.appendEvent(ev('r2', i))
    s.deleteEvents('r1')
    s.deleteRun('r2')
    expect(check(s)).toMatchObject({ state: 'none' })
    expect((raw(s, 'SELECT COUNT(*) AS n FROM audit_chain') as Array<{ n: number }>)[0]?.n).toBe(0)
    // and a run id that is written again starts a new chain
    s.appendEvent(ev('r1', 1))
    expect(check(s)).toMatchObject({ state: 'ok', covered: 1 })
  })
})

describe('the pure checker', () => {
  const build = (n: number): { links: ChainRow[]; events: Array<{ id: string; seq: number; data: string }> } => {
    const links: ChainRow[] = []
    const events: Array<{ id: string; seq: number; data: string }> = []
    for (let i = 1; i <= n; i++) {
      const data = JSON.stringify({ seq: i })
      events.push({ id: `r:${i}`, seq: i, data })
      links.push(nextLink(links[links.length - 1], 'r', `r:${i}`, i, data, i))
    }
    return { links, events }
  }
  it('ok, edited, removed, added, link', () => {
    const { links, events } = build(4)
    expect(verifyRun(links, events)).toBe('ok')
    expect(verifyRun(links, events.map((e) => (e.seq === 2 ? { ...e, data: '{"seq":99}' } : e)))).toBe('edited')
    expect(verifyRun(links, events.filter((e) => e.seq !== 3))).toBe('removed')
    expect(verifyRun(links, [...events, { id: 'r:7', seq: 7, data: '{}' }])).toBe('added')
    expect(verifyRun(links.filter((l) => l.seq !== 2), events)).toBe('link')
    expect(verifyRun([...links].reverse(), events)).toBe('ok') // the order the rows come in does not matter
    expect(verifyRun(links.map((l) => (l.seq === 2 ? { ...l, prev: 'x' } : l)), events)).toBe('link')
  })
})

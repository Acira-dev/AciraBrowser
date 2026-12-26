// SPDX-License-Identifier: AGPL-3.0-only
// R101 SEC-L2b (S2 item 2): the latest state of the history's hash chain is also kept outside the database (audit/seal.ts, sealed with the OS store); deleting a whole TAIL of events, a whole
// session, or rewriting everything is then the existing plain warning. A crash between the seal and the commit, Acira's own deletions, a seal that cannot be read and a store without an OS
// store never raise it. A seal that cannot be written never stops the store.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EMPTY_STATE, stateOfTails, sameState, withAppend, withRemoval } from '../../src/audit/seal'
import type { RunEvent, SecretBox } from '../../src/contracts'
import { createStore, type AgentStore } from '../../src/store'

let dir: string
let open: AgentStore[] = []
let clock = 1_000_000
const messages: string[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acira-seal-'))
  open = []
  clock = 1_000_000
  messages.length = 0
})
afterEach(() => {
  for (const s of open) s.close()
  fs.rmSync(dir, { recursive: true, force: true })
})
/** A stand-in for the OS store: reversible, not readable as text. */
const box = (available = true): SecretBox => ({
  available: () => available,
  encrypt: (p: string) => `os:${Buffer.from(p, 'utf8').reverse().toString('base64')}`,
  decrypt: (c: string) => {
    if (!c.startsWith('os:')) throw new Error('not ours')
    return Buffer.from(Buffer.from(c.slice(3), 'base64').reverse()).toString('utf8')
  },
})
const make = (b: SecretBox | undefined = box()): AgentStore => {
  const s = createStore({ dir, now: () => clock, ...(b ? { auditSeal: b } : {}), log: (m) => messages.push(m) })
  open.push(s)
  return s
}
const reopen = (s: AgentStore, b: SecretBox | undefined = box()): AgentStore => {
  s.close()
  open.splice(open.indexOf(s), 1)
  clock += 60_000 // past the 15 s of memory of the check
  return make(b)
}
const ev = (runId: string, seq: number): RunEvent => ({ runId, chatId: 'c1', seq, at: 1000 + seq, type: 'run.state', state: 'running' }) as RunEvent
const sql = (store: AgentStore, text: string, ...args: Array<string | number>): void => {
  const db = new DatabaseSync(store.paths.dbFile)
  try { db.prepare(text).run(...args) } finally { db.close() }
}
const seal = (): string => path.join(dir, 'audit-seal.bin')
const fill = (s: AgentStore, run: string, n: number): void => { for (let i = 1; i <= n; i++) s.appendEvent(ev(run, i)) }

describe('the state arithmetic', () => {
  it('is the same whether built from the tails or by appends and removals, in any order', () => {
    let s = EMPTY_STATE
    s = withAppend(s, 'a', undefined, { n: 1, hash: 'h1' })
    s = withAppend(s, 'b', undefined, { n: 1, hash: 'g1' })
    s = withAppend(s, 'a', { n: 1, hash: 'h1' }, { n: 2, hash: 'h2' })
    expect(sameState(s, stateOfTails([{ runId: 'b', n: 1, hash: 'g1' }, { runId: 'a', n: 2, hash: 'h2' }]))).toBe(true)
    expect(s).toMatchObject({ links: 3, runs: 2 })
    expect(sameState(withRemoval(s, 'a', { n: 2, hash: 'h2' }), stateOfTails([{ runId: 'b', n: 1, hash: 'g1' }]))).toBe(true)
    expect(sameState(withRemoval(withRemoval(s, 'a', { n: 2, hash: 'h2' }), 'b', { n: 1, hash: 'g1' }), EMPTY_STATE)).toBe(true)
  })
})

describe('the seal outside the database', () => {
  it('is quiet in ordinary use: writes, a reopen, Acira’s own deletion of a session and of its events', () => {
    let s = make()
    fill(s, 'r1', 3)
    fill(s, 'r2', 2)
    expect(s.verifyAuditChain!()).toMatchObject({ state: 'ok', covered: 2 })
    s = reopen(s)
    expect(s.verifyAuditChain!()).toMatchObject({ state: 'ok', covered: 2 })
    s.deleteRun('r1')
    s = reopen(s)
    expect(s.verifyAuditChain!()).toMatchObject({ state: 'ok', covered: 1 })
    s.deleteEvents('r2')
    s = reopen(s)
    expect(s.verifyAuditChain!().state).toBe('none')
    fill(s, 'r3', 1)
    s = reopen(s)
    expect(s.verifyAuditChain!().state).toBe('ok')
    expect(messages).toEqual([])
  })

  it('catches a whole TAIL of events deleted from the database (events and their links), which the chain alone cannot', () => {
    let s = make()
    fill(s, 'r1', 5)
    const before = s.verifyAuditChain!()
    expect(before.state).toBe('ok')
    s.close()
    open.splice(0)
    // the realistic edit: events 4 and 5 and their links removed with a tool; what is left is a valid, shorter chain
    const db = new DatabaseSync(path.join(dir, 'agent.sqlite'))
    db.prepare("DELETE FROM events WHERE id IN ('r1:4','r1:5')").run()
    db.prepare("DELETE FROM audit_chain WHERE id IN ('r1#4','r1#5')").run()
    db.close()
    clock += 60_000
    s = make()
    expect(s.verifyAuditChain!()).toMatchObject({ state: 'broken', tail: true, brokenCount: 0 })
    expect(messages.join('\n')).toMatch(/does not match/)
    // and it stays said on the next opens while that history is there
    s = reopen(s)
    expect(s.verifyAuditChain!()).toMatchObject({ state: 'broken', tail: true })
  })

  it('catches a whole session removed, everything deleted, and a history rewritten from the start', () => {
    for (const how of ['session', 'all', 'rewrite'] as const) {
      open.splice(0).forEach((x) => x.close())
      fs.rmSync(dir, { recursive: true, force: true })
      fs.mkdirSync(dir)
      let s = make()
      fill(s, 'r1', 3)
      fill(s, 'r2', 2)
      s.close()
      open.splice(0)
      const db = new DatabaseSync(path.join(dir, 'agent.sqlite'))
      if (how === 'session') { db.prepare("DELETE FROM events WHERE run_id = 'r2'").run(); db.prepare("DELETE FROM audit_chain WHERE run_id = 'r2'").run() }
      else if (how === 'all') { db.prepare('DELETE FROM events').run(); db.prepare('DELETE FROM audit_chain').run() }
      else {
        // events and every link of r2 rewritten consistently: the chain itself is valid
        db.prepare("DELETE FROM events WHERE run_id = 'r2'").run()
        db.prepare("DELETE FROM audit_chain WHERE run_id = 'r2'").run()
        db.close()
        const plain = createStore({ dir, now: () => clock })
        for (let i = 1; i <= 2; i++) plain.appendEvent({ ...ev('r2', i), at: 9 })
        plain.close()
      }
      if (how !== 'rewrite') db.close()
      clock += 60_000
      s = make()
      expect(s.verifyAuditChain!().state, how).toBe('broken')
    }
  })

  it('does not call a crash between the seal and the commit a deletion (the seal is written first and holds the state before it)', () => {
    const s = make()
    fill(s, 'r1', 3)
    const sealedBefore = fs.readFileSync(seal(), 'utf8')
    // the seal of an event 4 that never reached the database: written, then the process died
    const b = box()
    const state = JSON.parse(b.decrypt(sealedBefore)) as { cur: { agg: string; links: number; runs: number }; prev: unknown; v: number; at: number }
    const rd = new DatabaseSync(s.paths.dbFile)
    const tail = JSON.parse(String((rd.prepare("SELECT data FROM audit_chain WHERE id = 'r1#3'").get() as { data: string }).data)) as { hash: string }
    rd.close()
    const next = withAppend(state.cur, 'r1', { n: 3, hash: tail.hash }, { n: 4, hash: 'f'.repeat(64) })
    fs.writeFileSync(seal(), b.encrypt(JSON.stringify({ v: 1, cur: next, prev: state.cur, at: 1 })))
    const again = reopen(s)
    expect(again.verifyAuditChain!()).toMatchObject({ state: 'ok', covered: 1 })
    expect(messages).toEqual([])
  })

  it('a deletion that fails leaves the seal as it was', () => {
    const s = make()
    fill(s, 'r1', 2)
    sql(s, 'ALTER TABLE runs RENAME TO runs_gone') // deleteRun now fails inside its transaction
    expect(() => s.deleteRun('r1')).toThrow()
    sql(s, 'ALTER TABLE runs_gone RENAME TO runs')
    const again = reopen(s)
    expect(again.verifyAuditChain!()).toMatchObject({ state: 'ok', covered: 1 })
  })

  it('a seal that cannot be read (another user, a changed file) is started afresh without a warning; no OS store means nothing is kept or checked', () => {
    let s = make()
    fill(s, 'r1', 2)
    s.close()
    open.splice(0)
    fs.writeFileSync(seal(), 'not a seal')
    s = make()
    expect(s.verifyAuditChain!().state).toBe('ok')
    expect(messages.join('\n')).toMatch(/could not be read/)
    fs.rmSync(seal())
    const none = reopen(s, box(false))
    expect(fs.existsSync(seal())).toBe(false)
    none.appendEvent(ev('r1', 3))
    expect(fs.existsSync(seal())).toBe(false)
    expect(none.verifyAuditChain!().state).toBe('ok')
  })

  it('keeps nothing readable in the file', () => {
    const s = make()
    fill(s, 'r1', 2)
    const text = fs.readFileSync(seal(), 'utf8')
    expect(text.startsWith('os:')).toBe(true)
    expect(text).not.toContain('r1')
    expect(text).not.toContain('agg')
  })

  it('a seal that cannot be written never stops a write', () => {
    const s = make()
    fill(s, 'r1', 1)
    fs.rmSync(seal())
    fs.mkdirSync(seal()) // a directory where the file goes: every later write of the seal fails
    expect(() => fill(s, 'r1b', 2)).not.toThrow()
    expect(s.events('r1b')).toHaveLength(2)
    expect(messages.join('\n')).toMatch(/switched off/)
  })
})

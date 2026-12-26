// SPDX-License-Identifier: AGPL-3.0-only
// Beta 15, P-1 of the security review: the watch on the organisation's policy can be lost without a word (its folder is deleted and made again, as some management tools do). Every new task reads the file again in ONE place
// (run-manager createRun) before anything of it is built, so a tightened rule never waits for the next start of Acira. The watch here hears nothing at all.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createManagedPolicy, managedLocations, type ManagedPolicyService } from '../../src/enterprise/managed-policy'
import { makeHarness, MemStore, scriptedModel, type Harness } from './helpers'

const undo: Array<() => unknown> = []
afterEach(async () => { for (const f of undo.splice(0).reverse()) await f() })
const deaf = { on: () => deaf, close: () => undefined } as unknown as fs.FSWatcher

function set(first: string | null) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acira-p1-')), dir = path.join(root, 'policy')
  undo.push(() => fs.rmSync(root, { recursive: true, force: true }))
  const put = (text: string) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'managed-policy.json'), text) }
  if (first !== null) put(first)
  const log: string[] = []
  let watches = 0
  const m: ManagedPolicyService = createManagedPolicy({
    locations: managedLocations({ testDir: dir }), secondLookMs: 60_000, weakLocation: () => false, log: (l) => log.push(l),
    fsApi: { readFileSync: fs.readFileSync, statSync: fs.statSync, existsSync: fs.existsSync, watch: (() => { watches++; return deaf }) as never } as never,
  })
  undo.push(() => m.dispose())
  const { model, calls } = scriptedModel(Array.from({ length: 6 }, () => ({ text: 'Done.' })))
  const h: Harness = makeHarness({ model, store: new MemStore(), overrides: { enterprise: { paused: () => !m.agentAllowed(), atStart: () => { m.refresh() }, clampPosture: (p: never) => m.clampPosture(p) } } as never })
  undo.push(() => h.rt.dispose())
  const rt = h.rt as unknown as { startRun: (i: unknown) => Promise<{ runId: string }> }
  const posture = (runId: string) => h.rt.runContext(runId)!.posture
  return { dir, put, m, log, h, rt, calls, posture, watches: () => watches, replace: (text: string) => { fs.rmSync(dir, { recursive: true, force: true }); put(text) } }
}
const OPEN = JSON.stringify({ version: 1 }), TIGHT = JSON.stringify({ version: 1, mode: { ceiling: 'read_only' } }), OFF = JSON.stringify({ version: 1, agent: { allowed: false } })

describe('the organisation\'s policy at the start of a task', () => {
  it('folder deleted and made again with a tighter rule, nothing heard: a typed task follows it, and the watch is set up again once', async () => {
    const s = set(OPEN)
    const a = await s.h.rt.send({ chatId: 'c1', text: 'Read the page', posture: 'ask_first' })
    expect(s.posture(a.runId)).toBe('ask_first'); await s.h.rt.idle()
    expect(s.watches()).toBe(1)
    s.replace(TIGHT)
    const b = await s.h.rt.send({ chatId: 'c2', text: 'Read the page', posture: 'ask_first' })
    expect(s.posture(b.runId)).toBe('read_only'); await s.h.rt.idle()
    expect(s.watches()).toBe(2)
    await s.h.rt.send({ chatId: 'c3', text: 'Read the page' }); await s.h.rt.idle()
    expect(s.watches()).toBe(2)
  })
  it('a schedule, a skill and the same message sent again in a chat (Try again, Resume) follow it too', async () => {
    for (const start of [
      (s: ReturnType<typeof set>) => s.rt.startRun({ principal: { kind: 'schedule', scheduleId: 'sch' }, prompt: 'Read the page', posture: 'ask_first' }),
      (s: ReturnType<typeof set>) => s.rt.startRun({ principal: { kind: 'agent', chatId: 'c1' }, chatId: 'c1', prompt: 'Read the page', posture: 'ask_first', seedRules: [] }),
      (s: ReturnType<typeof set>) => s.h.rt.send({ chatId: 'c1', text: 'Read the page', posture: 'ask_first' }),
    ]) {
      const s = set(OPEN)
      await s.h.rt.send({ chatId: 'c1', text: 'Read the page', posture: 'ask_first' }); await s.h.rt.idle()
      s.replace(TIGHT)
      const r = await start(s)
      expect(s.posture(r.runId)).toBe('read_only'); await s.h.rt.idle()
    }
  })
  it('a policy that now forbids the agent holds the very start that read it; the model is never asked', async () => {
    const s = set(OPEN)
    s.replace(OFF)
    await expect(s.h.rt.send({ chatId: 'c1', text: 'Read the page' })).rejects.toMatchObject({ code: 'paused' })
    await expect(s.rt.startRun({ principal: { kind: 'schedule', scheduleId: 'sch' }, prompt: 'Read the page' })).rejects.toMatchObject({ code: 'paused' })
    expect(s.calls).toHaveLength(0)
  })
  it('a broken file: the last good policy stays, or with a strict one the agent is off, as at the start of Acira', async () => {
    const s = set(TIGHT)
    s.replace('{ "version": 1, half')
    const r = await s.h.rt.send({ chatId: 'c1', text: 'Read the page', posture: 'ask_first' })
    expect(s.m.snapshot().state).toBe('invalid'); expect(s.posture(r.runId)).toBe('read_only'); await s.h.rt.idle()
    const t = set(JSON.stringify({ version: 1, strict: true }))
    t.replace('{ "version": 1, half')
    await expect(t.h.rt.send({ chatId: 'c1', text: 'Read the page' })).rejects.toMatchObject({ code: 'paused' })
  })
  it('a file that is gone: the start that finds it so still follows the last policy (it may be a save); it is given up only when it is still gone at the second look', async () => {
    const s = set(TIGHT)
    fs.rmSync(s.dir, { recursive: true, force: true })
    const r = await s.h.rt.send({ chatId: 'c1', text: 'Read the page', posture: 'ask_first' })
    expect(s.posture(r.runId)).toBe('read_only'); await s.h.rt.idle()
  })
  it('no policy on the computer: one look at the folder, no file read, nothing logged, no new watch; a policy that arrives unheard is followed', async () => {
    const s = set(null)
    const reads = { n: 0 }
    const m = createManagedPolicy({ locations: managedLocations({ testDir: s.dir }), secondLookMs: 60_000, log: (l) => s.log.push(l), fsApi: { statSync: fs.statSync, existsSync: fs.existsSync, watch: (() => deaf) as never, readFileSync: ((p: string) => { reads.n++; return fs.readFileSync(p) }) as never } as never })
    undo.push(() => m.dispose())
    const before = reads.n
    for (let i = 0; i < 50; i++) m.refresh()
    expect(reads.n).toBe(before); expect(s.log).toEqual([])
    const a = await s.h.rt.send({ chatId: 'c1', text: 'Read the page', posture: 'ask_first' })
    expect(s.posture(a.runId)).toBe('ask_first'); await s.h.rt.idle(); expect(s.watches()).toBe(1)
    s.put(TIGHT)
    const b = await s.h.rt.send({ chatId: 'c2', text: 'Read the page', posture: 'ask_first' })
    expect(s.posture(b.runId)).toBe('read_only'); await s.h.rt.idle()
  })
  it('a message into a running task reads nothing: only a new task does', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../src/runtime/run-manager.ts'), 'utf8')
    expect(src.match(/enterprise\?\.atStart/g)).toHaveLength(1)
    expect(src.slice(src.indexOf('private async createRun('), src.indexOf('private async createRunStarting('))).toContain('enterprise?.atStart')
    expect(fs.readFileSync(path.join(__dirname, '../../src/compose.ts'), 'utf8')).toContain('atStart: () => ent?.runtime.atStart()')
  })
})

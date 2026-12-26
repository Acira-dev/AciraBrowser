// SPDX-License-Identifier: AGPL-3.0-only
// ORPHAN1 (RULED 14 Dec 2026 by the team): the journal of the tasks this install has open at the server (net/open-tasks.ts). A note to self: small, bounded, never trusted for anything but "end these", and it never
// breaks a start whatever state the file is in.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as nodeFs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createOpenTasksJournal, OPEN_TASKS_FILE, OPEN_TASK_MAX_AGE_MS } from '../../src/guard/net/open-tasks'
import type { InstallKeyFs } from '../../src/guard/net/install-key'

const dir = (): string => mkdtempSync(join(tmpdir(), 'orphan1-journal-'))
const T0 = 1_800_000_000_000

describe('the journal of open tasks', () => {
  it('keeps a note across a restart (a new journal on the same folder), replaces it by id, and drops it', () => {
    const d = dir()
    const a = createOpenTasksJournal({ dir: d, now: () => T0 })
    a.put({ id: 'run-1', p: 'prof-a', s: 0, at: T0 })
    a.put({ id: 'run-2', p: '', s: 4, at: T0 })
    a.put({ id: 'run-1', p: 'prof-a', s: 9, at: T0 })
    const b = createOpenTasksJournal({ dir: d, now: () => T0 + 1000 })
    expect(b.list()).toEqual([{ id: 'run-2', p: '', s: 4, at: T0 }, { id: 'run-1', p: 'prof-a', s: 9, at: T0 }])
    b.remove('run-2')
    b.remove('never-there')
    expect(createOpenTasksJournal({ dir: d, now: () => T0 + 1000 }).list().map((e) => e.id)).toEqual(['run-1'])
  })

  it('carries ids, a profile id, a number and a time: nothing else (no text, no address, no token)', () => {
    const d = dir()
    const j = createOpenTasksJournal({ dir: d, now: () => T0 })
    j.put({ id: 'run-1', p: 'prof-a', s: 3, at: T0 })
    const raw = JSON.parse(readFileSync(join(d, OPEN_TASKS_FILE), 'utf8')) as { v: number; tasks: Array<Record<string, unknown>> }
    expect(Object.keys(raw)).toEqual(['v', 'tasks'])
    expect(Object.keys(raw.tasks[0]!).sort()).toEqual(['at', 'id', 'p', 's'])
  })

  it('a note older than three hours is never acted on (the server freed it long before)', () => {
    const d = dir()
    const j = createOpenTasksJournal({ dir: d, now: () => T0 })
    j.put({ id: 'old', p: '', s: 1, at: T0 - OPEN_TASK_MAX_AGE_MS - 1 })
    j.put({ id: 'young', p: '', s: 1, at: T0 - 1000 })
    expect(j.list().map((e) => e.id)).toEqual(['young'])
  })

  it('a damaged, foreign or hand-edited file is "nothing to end", never an error', () => {
    const d = dir()
    const f = join(d, OPEN_TASKS_FILE)
    for (const text of ['', 'not json', '[]', '{"v":2,"tasks":[]}', '{"v":1,"tasks":"x"}', JSON.stringify({ v: 1, tasks: [{ id: '../../x', p: '', s: 0, at: T0 }, { id: 'ok', p: 'p'.repeat(65), s: 0, at: T0 }, { id: 'neg', p: '', s: -1, at: T0 }, { id: 'frac', p: '', s: 1.5, at: T0 }, { id: 'nan', p: '', s: 0, at: 'x' }, null, 7] })]) {
      writeFileSync(f, text)
      expect(createOpenTasksJournal({ dir: d, now: () => T0 }).list(), text.slice(0, 30)).toEqual([])
    }
    writeFileSync(f, JSON.stringify({ v: 1, tasks: [{ id: 'good', p: '', s: 2, at: T0 }, { id: 'bad id', p: '', s: 2, at: T0 }] }))
    expect(createOpenTasksJournal({ dir: d, now: () => T0 }).list().map((e) => e.id)).toEqual(['good'])
  })

  it('holds at most 32 notes (the newest)', () => {
    const j = createOpenTasksJournal({ dir: dir(), now: () => T0 })
    for (let i = 0; i < 40; i++) j.put({ id: `run-${i}`, p: '', s: 0, at: T0 })
    const ids = j.list().map((e) => e.id)
    expect(ids).toHaveLength(32)
    expect(ids[0]).toBe('run-8')
    expect(ids[31]).toBe('run-39')
  })

  it('a folder that cannot be written never throws; what this run noted is still known to this run', () => {
    const fsx = { ...(nodeFs as unknown as InstallKeyFs), writeFileSync: () => { throw new Error('read-only') } } as InstallKeyFs
    const j = createOpenTasksJournal({ dir: dir(), fileSystem: fsx, now: () => T0 })
    expect(() => j.put({ id: 'run-1', p: '', s: 0, at: T0 })).not.toThrow()
    expect(j.list().map((e) => e.id)).toEqual(['run-1'])
    expect(() => j.remove('run-1')).not.toThrow()
  })

  it('a note that does not fit is not kept', () => {
    const j = createOpenTasksJournal({ dir: dir(), now: () => T0 })
    j.put({ id: 'bad id', p: '', s: 0, at: T0 })
    j.put({ id: 'run-1', p: '', s: -2, at: T0 })
    j.put({ id: 'run-2', p: '', s: 1_000_001, at: T0 })
    expect(j.list()).toEqual([])
  })
})

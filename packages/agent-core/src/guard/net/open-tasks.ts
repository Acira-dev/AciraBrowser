// SPDX-License-Identifier: AGPL-3.0-only
// ORPHAN1 (RULED 14 Dec 2026 by the team): the tasks THIS install started at the guard server and has not ended there yet. A window closed right after Stop, a crash or a power cut leaves such a task
// counted as "running" at the accounts (a Free plan allows one): every start of the next launch was refused `too_many_running` until the server's own expiry. The journal is only a note to self: the task id, the
// profile that started it, and the last call number its connection used (the server answers a call only in order, so the end of a task needs it). The next launch (or a start refused `too_many_running`)
// ends each of them for real (task-lifecycle.ts `settleOrphans`): the server decides what that costs, exactly as it does for an end sent in time.
//   not a security record  it grants nothing. A task id in it can only be ENDED with this install's signed call and the owning account's token; the server refuses every other install and account. A missing, edited or
//                          damaged file is "nothing to settle" (the server's own expiry and the accounts' sweep remain the net under it); it is never read for a limit, an allowance or a permit.
//   small and bounded      at most MAX_ENTRIES tasks, each older than MAX_AGE_MS dropped; the file is written whole, through a temporary file and a rename, mode 0600; a write that fails is ignored.
import * as nodeFs from 'node:fs'
import * as path from 'node:path'
import type { InstallKeyFs } from './install-key'

export const OPEN_TASKS_FILE = 'guard-open-tasks.json'
const VERSION = 1
const MAX_ENTRIES = 32
/** What the server would have freed on its own long before (the accounts' sweep is 120 minutes): an older note is dropped, never sent. */
export const OPEN_TASK_MAX_AGE_MS = 3 * 60 * 60_000
const ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/

/** `id` the task id (the run id), `p` the browser profile that started it ('' = none), `s` the last call number its connection used, `at` when it started (ms, wall clock). */
export interface OpenTaskEntry { id: string; p: string; s: number; at: number }

export interface OpenTasksJournal {
  readonly file: string
  /** The notes still worth acting on (young enough, well formed). Never throws; a missing or damaged file is the empty list. */
  list(): OpenTaskEntry[]
  /** Adds or replaces the note of a task. */
  put(e: OpenTaskEntry): void
  /** Drops the note of a task (it was ended at the server, or there is nothing left to end). */
  remove(id: string): void
}

export interface OpenTasksDeps {
  /** the install key's folder (`<userData>/guard`) */
  dir: string
  fileSystem?: InstallKeyFs
  now?: () => number
}

const entryOk = (e: unknown): e is OpenTaskEntry => {
  if (typeof e !== 'object' || e === null) return false
  const o = e as Record<string, unknown>
  return typeof o.id === 'string' && ID_RE.test(o.id) && typeof o.p === 'string' && o.p.length <= 64 && Number.isInteger(o.s) && (o.s as number) >= 0 && (o.s as number) <= 1_000_000 && typeof o.at === 'number' && Number.isFinite(o.at)
}

export function createOpenTasksJournal(deps: OpenTasksDeps): OpenTasksJournal {
  const fsx: InstallKeyFs = deps.fileSystem ?? (nodeFs as unknown as InstallKeyFs)
  const file = path.join(deps.dir, OPEN_TASKS_FILE)
  const now = deps.now ?? Date.now
  let held: OpenTaskEntry[] | null = null // what this process last read or wrote: a task of THIS run is never lost to a read that raced a write

  const read = (): OpenTaskEntry[] => {
    try {
      const raw = JSON.parse(fsx.readFileSync(file, 'utf8')) as { v?: unknown; tasks?: unknown }
      if (raw.v !== VERSION || !Array.isArray(raw.tasks) || raw.tasks.length > MAX_ENTRIES * 2) return []
      return raw.tasks.filter(entryOk).map((e) => ({ id: e.id, p: e.p, s: e.s, at: e.at }))
    } catch { return [] }
  }
  const load = (): OpenTaskEntry[] => (held ??= read())
  const young = (e: OpenTaskEntry): boolean => { const age = now() - e.at; return age < OPEN_TASK_MAX_AGE_MS }
  const write = (list: OpenTaskEntry[]): void => {
    held = list
    try {
      fsx.mkdirSync(path.dirname(file), { recursive: true })
      const tmp = `${file}.tmp`
      fsx.writeFileSync(tmp, JSON.stringify({ v: VERSION, tasks: list }), { mode: 0o600 })
      fsx.renameSync(tmp, file)
    } catch { /* the note could not be kept: the server's own expiry stays the net */ }
  }

  return {
    file,
    list: () => load().filter(young),
    put(e) {
      if (!entryOk(e)) return
      const list = load().filter((x) => x.id !== e.id && young(x))
      list.push({ id: e.id, p: e.p, s: e.s, at: e.at })
      write(list.slice(-MAX_ENTRIES))
    },
    remove(id) {
      const list = load()
      if (!list.some((x) => x.id === id)) return
      write(list.filter((x) => x.id !== id))
    },
  }
}

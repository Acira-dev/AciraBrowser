// SPDX-License-Identifier: AGPL-3.0-only
// SEC-R110: what a hosted coding agent started, written down so that it can still be ended when the normal way did not get to it.
//
// The normal end is the tree kill of proc.ts (taskkill /T from the live root). It cannot reach a program whose parent has already gone: the adapter that crashed or was ended from outside while
// its CLI kept running, or the whole browser that was closed hard (a crash, Task Manager, Windows shutting down) before a Stop finished. For those the host keeps, per hosted run, the processes it
// knows: the agent's own process and the programs the adapter reports having started, each as pid AND creation time (proc-identity.ts), in a small file next to the agent's data (pids and
// times only; nothing a program said). The record is cleared when the kill was confirmed. A record that is still there at the next start is checked: a process that is STILL the recorded one
// (same pid, same creation time) is ended with its tree and the run says so; a pid that is gone or belongs to another program now is left alone; a process that was never identified (the browser
// went down in the first moments of the run) is never ended, only reported.
//
// A pid is only a number. The hook reports a program's pid when it starts, but its creation time is read a fraction of a second later (one PowerShell script), and a short-lived program can be
// gone by then with its number handed to a foreign program. So a process is only recorded as ours when the system's own facts fit what was seen at the moment it started (SEC-R111):
//   - the agent's own process: created no later than its 'spawn' event (+ 50 ms);
//   - a program it started: its parent is the agent's process (or a program already accepted), it was created no later than the hook's report (+ 50 ms) and not before the agent's process;
// anything else is treated as gone and is never ended. The same facts are kept in the file and checked again when it is read at the next start; an entry that fails is dropped.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Logger } from '../mcp/ports'
import { createIdentityBatcher, endMatchingProcesses, isSafeName, type ProcFacts, type ScriptRunner } from './proc-identity'

/** A process is created before the moment it is reported to have started; the clocks of the two sides may differ by this much at most. */
export const SLACK_MS = 50

export interface PendingProc {
  pid: number
  /** Creation time, epoch ms; missing until the process was identified (about a third of a second after it started). */
  created?: number
  /** The parent's pid as the system reported it (programs started by the agent). */
  ppid?: number
  /** The image name at identification. */
  name?: string
  /** The moment (epoch ms) the process was seen to start: the agent's process at its 'spawn' event, a program when the hook reported it. */
  at?: number
  /** It had ended by the time it was identified (a short-lived helper), or it is not the process that was started (the number was handed out again): nothing to end, nothing unverified. */
  gone?: true
}

export interface PendingRecord {
  id: string
  agent: string
  agentName: string
  runId?: string
  chatId?: string
  startedAt: number
  root?: PendingProc
  children: PendingProc[]
}

export interface PendingOutcome {
  /** Processes that were still the recorded ones and were ended. */
  ended: number
  /** Recorded ones that were still there and could not be ended. */
  failed: number
  /** Processes that were never identified: not touched. */
  unverified: number
}

export interface PendingKillsDeps {
  /** Where the records are kept; without it they live in memory only (nothing survives a crash). */
  file?: string
  now?: () => number
  platform?: NodeJS.Platform
  /** Test seam: how PowerShell runs. */
  run?: ScriptRunner
  log?: Logger
}

const MAX_RECORDS = 50
const MAX_CHILDREN = 48

export interface PendingTracker {
  readonly id: string
  /** The agent's own process has started (`at`: when, epoch ms; default now). */
  root(pid: number, at?: number): void
  /** The agent's process started this program (`at`: when the hook saw it start, epoch ms; default now). */
  child(pid: number, at?: number): void
  /** Waits until every process told so far has been identified (or could not be). */
  identified(): Promise<void>
  /**
   * The adapter is gone and its programs are not: ends every recorded child that is still the recorded process (pid + creation time) with its tree.
   * The record is cleared when nothing is left to worry about.
   */
  endChildren(): Promise<PendingOutcome>
  /** The kill was confirmed (or there was nothing to kill): the record goes. */
  close(): void
}

/**
 * What is read back from the file is checked again with the same rules that let it in (SEC-R111): an entry with a creation time that does not fit what was seen when the process started (a missing
 * field, a creation time after the moment it started, a program created before the agent's process, a parent that is not the agent's process or an accepted program) is dropped, so it can never be
 * ended. An entry that was never identified (no creation time) stays: it is only ever reported.
 */
export function vet(rec: PendingRecord, log?: Logger): PendingRecord {
  let dropped = 0
  let root = rec.root
  if (root?.created !== undefined && !(root.at !== undefined && root.name !== undefined && isSafeName(root.name) && root.created <= root.at + SLACK_MS)) {
    dropped++
    root = undefined
  }
  const accepted = new Set<number>(root ? [root.pid] : [])
  const children: PendingProc[] = []
  for (const c of rec.children) {
    if (c.created === undefined) { children.push(c); continue }
    const fits = root?.created !== undefined && c.at !== undefined && c.ppid !== undefined && c.name !== undefined && isSafeName(c.name) && c.created <= c.at + SLACK_MS && c.created >= root.created && accepted.has(c.ppid)
    if (!fits) { dropped++; continue }
    accepted.add(c.pid)
    children.push(c)
  }
  if (dropped > 0) log?.('warn', 'acp: entries of the list of programs to end after a crash did not fit what was seen when they started and were dropped', { dropped })
  const { root: _unvetted, ...rest } = rec
  void _unvetted
  return { ...rest, ...(root ? { root } : {}), children }
}

export class PendingKills {
  private readonly now: () => number
  private readonly platform: NodeJS.Platform
  private readonly records = new Map<string, PendingRecord>()
  private readonly stale: PendingRecord[]
  private readonly identify: (pid: number) => Promise<ProcFacts | 'gone' | undefined>
  private seq = 0

  constructor(private readonly deps: PendingKillsDeps = {}) {
    this.now = deps.now ?? Date.now
    this.platform = deps.platform ?? process.platform
    this.identify = createIdentityBatcher(deps.run, this.platform)
    // what an earlier run of the browser left behind: only these are looked at by recover(); records of this run are never "leftovers"
    this.stale = this.load()
    for (const r of this.stale) this.records.set(r.id, r)
  }

  /** True when this machine can identify processes (Windows); elsewhere nothing is recorded. */
  get enabled(): boolean {
    return this.platform === 'win32'
  }

  /** Records still waiting from an earlier start (for the report at start-up). */
  leftovers(): readonly PendingRecord[] {
    return this.stale
  }

  begin(meta: { agent: string; agentName: string; runId?: string; chatId?: string }): PendingTracker {
    const id = `${this.now().toString(36)}-${(++this.seq).toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`
    const rec: PendingRecord = { id, agent: meta.agent, agentName: meta.agentName, ...(meta.runId ? { runId: meta.runId } : {}), ...(meta.chatId ? { chatId: meta.chatId } : {}), startedAt: this.now(), children: [] }
    const waiting = new Set<Promise<void>>()
    if (this.enabled) {
      this.records.set(id, rec)
      this.trim()
      this.save()
    }
    const watch = (task: Promise<unknown>): void => {
      waiting.add(task as Promise<void>)
      void task.finally(() => waiting.delete(task as Promise<void>))
    }
    const keep = (): void => {
      if (this.records.get(id) === rec) this.save()
    }
    /** What the system says about the agent's own process, once it is known and fits (undefined: nothing could be learned; 'gone': it is not the process that was started). */
    let rootFacts: Promise<ProcFacts | 'gone' | undefined> | undefined
    const tracker: PendingTracker = {
      id,
      root: (pid, at) => {
        if (!this.enabled || rec.root) return
        const startedAt = typeof at === 'number' && Number.isSafeInteger(at) ? at : this.now()
        const p: PendingProc = { pid, at: startedAt }
        rec.root = p
        keep()
        rootFacts = this.identify(pid).then((f) => {
          if (f === undefined) return undefined
          if (f === 'gone') { p.gone = true; keep(); return 'gone' as const }
          if (!isSafeName(f.name) || f.created > startedAt + SLACK_MS) { p.gone = true; keep(); return 'gone' as const } // created after it was said to start: another program has the number now
          p.created = f.created
          p.name = f.name
          keep()
          return f
        })
        watch(rootFacts)
      },
      child: (pid, at) => {
        if (!this.enabled || rec.children.length >= MAX_CHILDREN || rec.children.some((c) => c.pid === pid) || rec.root?.pid === pid) return
        const reportedAt = typeof at === 'number' && Number.isSafeInteger(at) ? at : this.now()
        const p: PendingProc = { pid, at: reportedAt }
        rec.children.push(p)
        keep()
        const root = rec.root
        watch(
          Promise.all([this.identify(pid), rootFacts ?? Promise.resolve('gone' as const)]).then(([f, rf]) => {
            if (f === undefined || rf === undefined) return // nothing could be learned: it stays "not identified" (reported, never ended)
            if (f === 'gone' || rf === 'gone' || !root) { p.gone = true; keep(); return }
            const parents = new Set<number>([root.pid, ...rec.children.filter((c) => c.created !== undefined && !c.gone).map((c) => c.pid)])
            const fits = isSafeName(f.name) && f.created <= reportedAt + SLACK_MS && f.created >= rf.created && parents.has(f.ppid)
            if (!fits) { p.gone = true; keep(); return } // another program has this number now: never ended
            p.created = f.created
            p.ppid = f.ppid
            p.name = f.name
            keep()
          }),
        )
      },
      identified: async () => {
        while (waiting.size > 0) await Promise.allSettled([...waiting])
      },
      endChildren: async () => {
        await tracker.identified()
        const out: PendingOutcome = { ended: 0, failed: 0, unverified: 0 }
        const known = rec.children.filter((c) => c.created !== undefined && !c.gone && c.name !== undefined && c.ppid !== undefined)
        out.unverified = rec.children.filter((c) => c.created === undefined && !c.gone).length
        if (known.length > 0) {
          const result = await endMatchingProcesses(known.map((c) => ({ pid: c.pid, created: c.created!, ppid: c.ppid!, name: c.name! })), this.deps.run, this.platform)
          for (const [, r] of result) {
            if (r === 'ended') out.ended++
            else if (r === 'failed') out.failed++
          }
        }
        if (out.failed === 0 && out.unverified === 0) tracker.close()
        return out
      },
      close: () => {
        if (this.records.delete(id)) this.save()
      },
    }
    return tracker
  }

  /**
   * At start-up: every record an earlier run left. A process that is still the recorded one is ended with its tree; the answer says, per record, what was found so the run can say so.
   * The records are cleared afterwards (a program that could not be ended is reported once, not at every start).
   */
  async recover(): Promise<Array<{ record: PendingRecord; outcome: PendingOutcome }>> {
    const out: Array<{ record: PendingRecord; outcome: PendingOutcome }> = []
    if (!this.enabled || this.stale.length === 0) return out
    const mine = [...this.stale]
    this.stale.length = 0
    const procs = (r: PendingRecord): PendingProc[] => [...(r.root ? [r.root] : []), ...r.children]
    const items: Array<{ pid: number; created: number; ppid?: number; name: string }> = []
    for (const r of mine) for (const p of procs(r)) if (p.created !== undefined && !p.gone && p.name !== undefined) items.push({ pid: p.pid, created: p.created, ...(p.ppid !== undefined ? { ppid: p.ppid } : {}), name: p.name })
    const results = items.length > 0 ? await endMatchingProcesses(items, this.deps.run, this.platform) : new Map()
    for (const r of mine) {
      const outcome: PendingOutcome = { ended: 0, failed: 0, unverified: 0 }
      for (const p of procs(r)) {
        if (p.gone) continue
        if (p.created === undefined) { outcome.unverified++; continue }
        const res = results.get(p.pid)
        if (res === 'ended') outcome.ended++
        else if (res === 'failed') outcome.failed++
      }
      this.records.delete(r.id)
      out.push({ record: r, outcome })
    }
    this.save()
    return out
  }

  private trim(): void {
    while (this.records.size > MAX_RECORDS) {
      const oldest = this.records.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.records.delete(oldest)
    }
  }

  private load(): PendingRecord[] {
    if (!this.enabled || !this.deps.file) return []
    try {
      const raw = JSON.parse(readFileSync(this.deps.file, 'utf8')) as { v?: number; records?: unknown }
      if (raw.v !== 1 || !Array.isArray(raw.records)) return []
      const out: PendingRecord[] = []
      for (const r of raw.records.slice(0, MAX_RECORDS) as Array<Record<string, unknown>>) {
        if (!r || typeof r.id !== 'string' || typeof r.agent !== 'string') continue
        const proc = (p: unknown): PendingProc | undefined => {
          const q = p as { pid?: unknown; created?: unknown; ppid?: unknown; name?: unknown; at?: unknown } | undefined
          const g = (p as { gone?: unknown } | undefined)?.gone === true
          return q && Number.isSafeInteger(q.pid) && (q.pid as number) > 0
            ? {
                pid: q.pid as number,
                ...(Number.isSafeInteger(q.created) ? { created: q.created as number } : {}),
                ...(Number.isSafeInteger(q.ppid) ? { ppid: q.ppid as number } : {}),
                ...(isSafeName(q.name) ? { name: q.name } : {}),
                ...(Number.isSafeInteger(q.at) ? { at: q.at as number } : {}),
                ...(g ? { gone: true as const } : {}),
              }
            : undefined
        }
        const root = proc(r.root)
        out.push(vet({
          id: r.id,
          agent: r.agent,
          agentName: typeof r.agentName === 'string' ? r.agentName.slice(0, 60) : r.agent,
          ...(typeof r.runId === 'string' ? { runId: r.runId } : {}),
          ...(typeof r.chatId === 'string' ? { chatId: r.chatId } : {}),
          startedAt: typeof r.startedAt === 'number' ? r.startedAt : 0,
          ...(root ? { root } : {}),
          children: (Array.isArray(r.children) ? r.children : []).slice(0, MAX_CHILDREN).map(proc).filter((p): p is PendingProc => !!p),
        }, this.deps.log))
      }
      return out
    } catch {
      return []
    }
  }

  private save(): void {
    const file = this.deps.file
    if (!file || !this.enabled) return
    try {
      mkdirSync(dirname(file), { recursive: true })
      const tmp = `${file}.tmp`
      writeFileSync(tmp, JSON.stringify({ v: 1, records: [...this.records.values()] }))
      renameSync(tmp, file)
    } catch (e) {
      this.deps.log?.('warn', 'acp: the list of programs to end after a crash could not be written', { why: e instanceof Error ? e.name : 'error' })
    }
  }
}

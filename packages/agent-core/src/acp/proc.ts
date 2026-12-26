// SPDX-License-Identifier: AGPL-3.0-only
// How the agent process is started. Two ways, one interface:
//   - child_process: for a native CLI (gemini --acp) and for tests;
//   - Electron's utilityProcess.fork: for a Node-based ACP adapter (claude-agent-acp, codex-acp) inside the installed browser. The installer burns the
//     RunAsNode fuse OFF, so "run Electron as Node" (ELECTRON_RUN_AS_NODE) does not exist there; a utility process is a real Node child that the fuse does
//     not touch, and it needs no Node on the person's computer.
//
// A utility process has stdout / stderr pipes but no stdin, so a tiny wrapper script (written next to the adapters on first use) is forked instead of the
// adapter: it makes `process.stdin` a stream fed by the parent over the process's message port, then imports the adapter. The adapter is unmodified.

import { StringDecoder } from 'node:string_decoder'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSpecFor } from './launch'
import { systemTool } from './system-tool'

export interface ProcessExit {
  code: number | null
  signal: string | null
  error?: string
}

export interface AcpProcess {
  readonly pid?: number
  /** Write to the agent's stdin. False when it is gone. */
  write(chunk: string): boolean
  onStdout(cb: (chunk: string) => void): void
  onStderr(cb: (chunk: string) => void): void
  onExit(cb: (info: ProcessExit) => void): void
  /** Kill the process AND everything it started. Synchronous, idempotent, never throws. */
  kill(): void
  closeStdin(): void
  /** SEC-R110: told once with the pid when the process has really started (a utility process only has a pid at its 'spawn' event). */
  onSpawn?(cb: (pid: number) => void): void
  /**
   * SEC-R110: told with the pid of each program the agent's own process starts (the utility wrapper's hook reports them; a plain child reports none) and the time (epoch ms) at which the hook
   * saw it start: the program was created before that moment, which is what keeps a number handed out again later from being taken for it.
   */
  onChild?(cb: (pid: number, at: number) => void): void
}

export interface SpawnRequest {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
  cwd: string
  platform?: NodeJS.Platform
  /**
   * A Node script to run (an ACP adapter's entry). With Electron's utilityProcess available it is forked there; otherwise `command` + `args` are used
   * (node, or Electron-as-node in a dev build).
   */
  nodeScript?: string
}

export type Spawner = (req: SpawnRequest) => AcpProcess

// ------------------------------------------------------------------------------------------------------------
// Process tree kill
// ------------------------------------------------------------------------------------------------------------

/** Every pid below `root` (children first), from `ps` on macOS / Linux. */
function descendantsPosix(root: number): number[] {
  const out: number[] = []
  try {
    const r = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 3_000 })
    const parentOf = new Map<number, number[]>()
    for (const line of String(r.stdout ?? '').split('\n')) {
      const [pid, ppid] = line.trim().split(/\s+/).map(Number)
      if (!Number.isFinite(pid) || !Number.isFinite(ppid)) continue
      const list = parentOf.get(ppid!) ?? []
      list.push(pid!)
      parentOf.set(ppid!, list)
    }
    const walk = (p: number): void => {
      for (const c of parentOf.get(p) ?? []) {
        walk(c)
        out.push(c)
      }
    }
    walk(root)
  } catch {
    /* best effort */
  }
  return out
}

/** What a tree kill reports when it could not be confirmed (recorded as a notice of the run, never silent). */
export type TreeKillWhy = 'unavailable' | 'failed' | 'root_alive' | 'give_up' | 'leftover_failed' | 'unverified'

/** The root process through ITS handle (never a pid number: a number can belong to another program a few seconds later). */
export interface TreeKillRoot {
  /** Kill the root itself, by its handle. Idempotent. */
  killRoot(): void
  /** Has the handle reported the root's exit? ("already gone" is only believed when it has.) */
  rootExited(): boolean
}

/** One attempt may take this long before it is given up; there are two attempts (one retry), so a kill is over in at most twice this. */
export const TREE_KILL_ATTEMPT_MS = 4_000
/** Quit and Stop-all wait for the trees this long at most (a little over both attempts). */
export const TREE_WAIT_MS = 2 * TREE_KILL_ATTEMPT_MS + 1_000

interface TreeKillRun { done: Promise<void> }
/** Windows tree kills in flight, by pid: a second request for the same tree (the run's end after Stop's own kill) does not start another taskkill. */
const treeKills = new Map<number, TreeKillRun>()
/** What the finished kills could not confirm, by pid, until the run that asked for it takes it (waitTreeKills). */
const treeKillResults = new Map<number, TreeKillWhy[]>()
let treeKillLog: ((pid: number, why: TreeKillWhy) => void) | undefined
/** The host's line in the log for a kill that could not be confirmed (the run's own notice comes from waitTreeKills). */
export const setTreeKillLog = (fn: ((pid: number, why: TreeKillWhy) => void) | undefined): void => { treeKillLog = fn }

/** SEC-R110: how many tree kills are in flight (or promised: a Stop that came before the process had started). The browser does not close its window or restart for an update while it is above 0. */
export const pendingTreeKillCount = (): number => treeKills.size

let deferredKills = 0
/**
 * SEC-R110: a Stop that comes before a utility process has reported 'spawn' (no pid yet, and Electron's kill does nothing for a process that has not started): the kill is promised here so that the
 * run's end, Stop-all and the quit wait for it, and is carried out when 'spawn' comes. `release` ends the promise (the kill ran, the process never started, or after the usual limit).
 */
export function deferTreeKill(): { release(): void } {
  const key = -(++deferredKills)
  let resolveDone!: () => void
  treeKills.set(key, { done: new Promise<void>((resolve) => { resolveDone = resolve }) })
  const timer = setTimeout(() => release(), TREE_WAIT_MS)
  timer.unref?.()
  function release(): void {
    clearTimeout(timer)
    if (treeKills.delete(key)) resolveDone()
  }
  return { release }
}

/**
 * Waits (with a limit) until the Windows tree kills that are running now have ended, and returns at once when none is. It takes no result: what a kill could not confirm stays for the run's own notice
 * (`waitTreeKills`). For a caller that must not let the app go on before the kills are done (the Stop of every task before the browser closes: the app's exit ends the root of a tree that a taskkill has not
 * walked yet, and what it started would stay).
 */
export async function settleTreeKills(pid?: number, limitMs = TREE_WAIT_MS): Promise<void> {
  const runs = pid === undefined ? [...treeKills.values()] : treeKills.has(pid) ? [treeKills.get(pid)!] : []
  if (runs.length === 0) return
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    Promise.allSettled(runs.map((r) => r.done)),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, limitMs)
      timer.unref?.()
    }),
  ])
  if (timer) clearTimeout(timer)
}

/**
 * Wait (with a limit) until the Windows tree kills in flight have ended: the one of `pid`, or every one. Resolves with what they could not confirm, for the caller to record as a notice of its run.
 * Quitting the app waits here, so the app does not end while the agent's processes are still being taken down.
 */
export async function waitTreeKills(pid?: number, limitMs = TREE_WAIT_MS): Promise<TreeKillWhy[]> {
  await settleTreeKills(pid, limitMs)
  const out: TreeKillWhy[] = []
  for (const key of pid === undefined ? [...treeKillResults.keys()] : [pid]) {
    out.push(...(treeKillResults.get(key) ?? []))
    treeKillResults.delete(key)
  }
  return out
}

/**
 * Kill `pid` and every process it started. Never throws.
 *
 * Windows: `taskkill /T /F` finds the tree FROM the live root, so the root must still be alive when it starts; it runs BESIDE the main loop (it used to be a synchronous call with a 4 s timeout, asked for two or three
 * times for one Stop, and held the whole main process: REAL53). The root's own kill (`root.killRoot`, by its handle) comes only after taskkill has ended or could not run (SEC-R109: killing the root at once made taskkill
 * find nothing, exit 128 and leave the whole tree running). Exit 128 means "gone" only when the handle itself has reported the root's exit. Any failure, a 128 for a root that was alive, or an attempt past its time is
 * tried once more; after that it is a recorded result (`waitTreeKills`, a notice of the run) and the host's log, and the root is killed by its handle. The agent's permission is revoked in the same turn as the kill is asked
 * for, so nothing it still does is allowed. Elsewhere the kill is immediate, as before.
 */
export function killPidTree(pid: number | undefined, platform: NodeJS.Platform = process.platform, root?: TreeKillRoot): void {
  const killRoot = (): void => {
    try {
      if (root && !root.rootExited()) root.killRoot()
    } catch {
      /* gone */
    }
  }
  if (pid === undefined) {
    killRoot()
    return
  }
  try {
    if (platform === 'win32') {
      if (treeKills.has(pid)) return
      let finish: () => void = () => undefined
      treeKills.set(pid, { done: new Promise<void>((resolve) => { finish = resolve }) })
      let attempts = 0
      let over = false
      let current: ChildProcess | undefined
      let giveUp: ReturnType<typeof setTimeout> | undefined
      const end = (why?: TreeKillWhy): void => {
        if (over) return
        over = true
        if (giveUp) clearTimeout(giveUp)
        if (why) {
          treeKillResults.set(pid, [...(treeKillResults.get(pid) ?? []), why])
          const forget = setTimeout(() => treeKillResults.delete(pid), 120_000)
          forget.unref?.()
          try {
            treeKillLog?.(pid, why)
          } catch {
            /* the log is best effort */
          }
        }
        treeKills.delete(pid)
        finish()
      }
      const failed = (why: TreeKillWhy): void => {
        if (over) return
        if (attempts < 2) attempt()
        else {
          killRoot() // the last resort, by the handle: at least the root goes
          end(why)
        }
      }
      const attempt = (): void => {
        attempts++
        if (giveUp) clearTimeout(giveUp)
        let k: ChildProcess
        try {
          // by its full path in the system folder (system-tool.ts); not there = it cannot run, and nothing else is tried in its place
          const taskkill = systemTool('taskkill.exe')
          if (!taskkill) throw new Error('no taskkill in the system folder')
          k = spawn(taskkill, ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
        } catch {
          failed('unavailable')
          return
        }
        current = k
        k.once('error', () => { if (current === k) failed('unavailable') })
        k.once('exit', (code) => {
          if (current !== k || over) return
          if (code === 0) {
            killRoot() // the tree and the root are gone; the handle's own bookkeeping
            end()
          } else if (code === 128 && (root ? root.rootExited() : true)) end() // "not found": the root had exited by itself
          else if (code !== 128 && root?.rootExited()) end() // a plain failure after the root had gone by itself: a retry could only find "not found" (the tree is walked from a live root), so it is not tried
          else failed(code === 128 ? 'root_alive' : 'failed')
        })
        k.unref()
        giveUp = setTimeout(() => {
          if (current !== k || over) return
          try {
            k.kill()
          } catch {
            /* gone */
          }
          failed('give_up')
        }, TREE_KILL_ATTEMPT_MS)
        giveUp.unref?.()
      }
      attempt()
      return
    }
    for (const d of descendantsPosix(pid)) {
      try {
        process.kill(d, 'SIGKILL')
      } catch {
        /* gone */
      }
    }
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      /* gone */
    }
    killRoot()
  } catch {
    killRoot()
  }
}

// ------------------------------------------------------------------------------------------------------------
// child_process
// ------------------------------------------------------------------------------------------------------------

export const childProcessSpawner: Spawner = (req) => {
  const platform = req.platform ?? process.platform
  const spec = spawnSpecFor(req.command, req.args, platform, req.env)
  let exited = false
  const exitCbs: Array<(i: ProcessExit) => void> = []
  const stdoutCbs: Array<(c: string) => void> = []
  const stderrCbs: Array<(c: string) => void> = []
  const fireExit = (info: ProcessExit): void => {
    if (exited) return
    exited = true
    for (const cb of exitCbs) cb(info)
  }
  let child: ChildProcess | undefined
  try {
    if (spec.refused) throw new Error(spec.refused)
    child = spawn(spec.command, spec.args, {
      cwd: req.cwd,
      env: req.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
      // POSIX: its own process group, so a kill can take the whole tree
      detached: platform !== 'win32',
    })
  } catch (e) {
    const error = e instanceof Error ? e.message : 'spawn failed'
    queueMicrotask(() => fireExit({ code: null, signal: null, error }))
  }
  if (child) {
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (c: string) => stdoutCbs.forEach((cb) => cb(c)))
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (c: string) => stderrCbs.forEach((cb) => cb(c)))
    child.stdin?.on('error', () => undefined)
    child.once('error', (e) => fireExit({ code: null, signal: null, error: e.message }))
    child.once('close', (code, signal) => fireExit({ code, signal }))
  }
  return {
    pid: child?.pid,
    // SEC-R110: a child_process has its pid as soon as it was started
    onSpawn: (cb) => {
      const pid = child?.pid
      if (typeof pid === 'number') queueMicrotask(() => cb(pid))
    },
    write: (chunk) => {
      const stdin = child?.stdin
      if (!stdin || stdin.destroyed || exited) return false
      try {
        stdin.write(chunk)
        return true
      } catch {
        return false
      }
    },
    onStdout: (cb) => void stdoutCbs.push(cb),
    onStderr: (cb) => void stderrCbs.push(cb),
    onExit: (cb) => void exitCbs.push(cb),
    kill: () => {
      if (!child || child.pid === undefined || exited) return
      const self = child
      const root: TreeKillRoot = {
        killRoot: () => void self.kill('SIGKILL'),
        rootExited: () => exited || self.exitCode !== null || self.signalCode !== null,
      }
      if (platform === 'win32') killPidTree(child.pid, platform, root)
      else {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          killPidTree(child.pid, platform, root)
        }
      }
    },
    closeStdin: () => {
      try {
        child?.stdin?.end()
      } catch {
        /* ignore */
      }
    },
  }
}

// ------------------------------------------------------------------------------------------------------------
// Electron utilityProcess
// ------------------------------------------------------------------------------------------------------------

/** The wrapper a utility process runs: stdin from the parent's messages, then the adapter named in ACIRA_ACP_ENTRY. Bump WRAPPER_VERSION when it changes. */
const WRAPPER_VERSION = 3
// process.stdin of a utility process is a non-configurable, already-empty stream, so it cannot be replaced. A worker thread's process.stdin CAN be fed
// (`stdin: true` makes `worker.stdin` the worker's process.stdin), so the adapter runs in a worker of the utility process, unmodified; its stdout / stderr
// flow to the utility process's own pipes.
export const UTILITY_WRAPPER_SOURCE = `'use strict'
// acira-acp-stdio v${WRAPPER_VERSION}: generated by Acira. Runs the ACP adapter named in ACIRA_ACP_ENTRY in a worker thread whose stdin is fed by the parent's messages.
const { Worker } = require('node:worker_threads')
const { pathToFileURL } = require('node:url')
const { join } = require('node:path')
const { existsSync } = require('node:fs')
const entry = process.env.ACIRA_ACP_ENTRY
if (!entry || !process.parentPort) { process.stderr.write('acira-acp-stdio: missing entry or parent port\\n'); process.exit(2) }
delete process.env.ACIRA_ACP_ENTRY
// SEC-R110: the adapter's own worker starts with the hook that reports the pid of every program the adapter starts (so Acira can end them if the adapter goes before they do)
const hook = join(__dirname, 'acira-acp-hook.v${WRAPPER_VERSION}.cjs')
const options = { stdin: true, stdout: false, stderr: false, env: process.env }
if (existsSync(hook)) options.execArgv = ['--require', hook]
const worker = new Worker(pathToFileURL(entry), options)
worker.on('message', (m) => { if (m && m.t === 'child' && Number.isSafeInteger(m.pid)) process.parentPort.postMessage({ t: 'child', pid: m.pid, at: Number.isSafeInteger(m.at) ? m.at : undefined }) })
process.parentPort.on('message', (e) => {
  const d = e && e.data
  if (!d) return
  if (d.t === 'w' && typeof d.s === 'string') worker.stdin.write(d.s)
  else if (d.t === 'end') worker.stdin.end()
})
worker.on('error', (err) => { process.stderr.write(String((err && err.stack) || err) + '\\n'); process.exit(1) })
worker.on('exit', (code) => process.exit(code))
`

/**
 * SEC-R110: runs inside the adapter's worker before the adapter: every program the adapter starts (spawn, fork, exec, execFile) is reported to the wrapper by its pid. It changes nothing else:
 * the call goes through with its own arguments and its own result, and a failure of the report is swallowed.
 */
export const UTILITY_HOOK_SOURCE = `'use strict'
// acira-acp-hook v${WRAPPER_VERSION}: generated by Acira. Reports the pid of each program the adapter starts; changes nothing else.
const wt = require('node:worker_threads')
const cp = require('node:child_process')
const port = wt.parentPort
const seen = new Set()
function report(child) {
  try {
    if (!port || !child) return
    const pid = child.pid
    if (Number.isSafeInteger(pid)) { if (!seen.has(pid)) { seen.add(pid); port.postMessage({ t: 'child', pid, at: Date.now() }) } }
    else if (typeof child.once === 'function') child.once('spawn', () => report(child))
  } catch (e) { /* the report is best effort */ }
}
for (const name of ['spawn', 'fork', 'exec', 'execFile']) {
  const original = cp[name]
  if (typeof original !== 'function') continue
  const wrapped = function (...args) { const child = original.apply(this, args); report(child); return child }
  try { Object.defineProperty(wrapped, 'name', { value: original.name }) } catch (e) { /* cosmetic */ }
  for (const key of Object.getOwnPropertySymbols(original)) wrapped[key] = original[key]
  cp[name] = wrapped
}
try { require('node:module').syncBuiltinESMExports() } catch (e) { /* CommonJS adapters see the change without it */ }
`

/** Writes (or refreshes) the wrapper and its hook under `dir` and returns the wrapper's path. */
export function ensureUtilityWrapper(dir: string): string {
  mkdirSync(dir, { recursive: true })
  const write = (file: string, source: string): void => {
    let current = ''
    try {
      current = readFileSync(file, 'utf8')
    } catch {
      /* first use */
    }
    if (current !== source) writeFileSync(file, source)
  }
  write(join(dir, `acira-acp-hook.v${WRAPPER_VERSION}.cjs`), UTILITY_HOOK_SOURCE)
  const file = join(dir, `acira-acp-stdio.v${WRAPPER_VERSION}.cjs`)
  write(file, UTILITY_WRAPPER_SOURCE)
  return file
}

interface UtilityProcessLike {
  pid?: number
  stdout?: NodeJS.ReadableStream | null
  stderr?: NodeJS.ReadableStream | null
  postMessage(message: unknown): void
  kill(): boolean
  on(event: 'exit', cb: (code: number) => void): unknown
  on(event: 'error' | 'spawn' | 'message', cb: (...a: unknown[]) => void): unknown
  once?(event: string, cb: (...a: unknown[]) => void): unknown
}

export interface ElectronLike {
  utilityProcess?: { fork(modulePath: string, args?: string[], options?: Record<string, unknown>): UtilityProcessLike }
}

/** Electron's module when this code runs in its main process, else undefined. Looked up at call time (this file is also loaded by plain Node tests). */
export function electronMain(): ElectronLike | undefined {
  try {
    if (typeof process.versions.electron !== 'string') return undefined
    const req: ((id: string) => unknown) | undefined = typeof require === 'function' ? require : undefined
    const e = req?.('electron') as ElectronLike | undefined
    return e && typeof e === 'object' && e.utilityProcess && typeof e.utilityProcess.fork === 'function' ? e : undefined
  } catch {
    return undefined
  }
}

export function utilityProcessSpawner(electron: ElectronLike, wrapperDir: string): Spawner {
  return (req) => {
    const fork = electron.utilityProcess!.fork
    const wrapper = ensureUtilityWrapper(wrapperDir)
    const platform = req.platform ?? process.platform
    let exited = false
    const exitCbs: Array<(i: ProcessExit) => void> = []
    const stdoutCbs: Array<(c: string) => void> = []
    const stderrCbs: Array<(c: string) => void> = []
    const fireExit = (info: ProcessExit): void => {
      if (exited) return
      exited = true
      promised?.release() // a Stop that was waiting for the process to start: it never will
      for (const cb of exitCbs) cb(info)
    }
    const spawnCbs: Array<(pid: number) => void> = []
    const childCbs: Array<(pid: number, at: number) => void> = []
    let spawned = false
    let killAsked = false
    let promised: { release(): void } | undefined
    let child: UtilityProcessLike | undefined
    try {
      child = fork(wrapper, [], {
        cwd: req.cwd,
        env: { ...req.env, ACIRA_ACP_ENTRY: req.nodeScript },
        stdio: 'pipe',
        serviceName: 'Acira coding agent',
      })
    } catch (e) {
      const error = e instanceof Error ? e.message : 'utility process failed to start'
      queueMicrotask(() => fireExit({ code: null, signal: null, error }))
    }
    /** The tree kill of the utility process: the adapter started the person's CLI as ITS child, so the whole tree goes FIRST, then the utility process itself (SEC-R109: only after the tree kill has ended, by its handle). */
    const carryOutKill = (): void => {
      const self = child
      if (!self || exited) {
        promised?.release()
        return
      }
      killPidTree(self.pid, platform, {
        killRoot: () => {
          try {
            self.kill()
          } catch {
            /* gone */
          }
        },
        rootExited: () => exited,
      })
      if (promised) {
        const p = promised
        promised = undefined
        void settleTreeKills(self.pid, TREE_WAIT_MS).then(() => p.release())
      }
    }
    if (child) {
      // A pipe hands over pieces cut at any byte: a letter of several bytes (Arabic, Chinese, an accent, an emoji) can be cut in two. One decoder per stream keeps the first half until the second comes
      // (decoding each piece alone turned both halves into replacement marks in the answer).
      const outDecoder = new StringDecoder('utf8')
      const errDecoder = new StringDecoder('utf8')
      child.stdout?.on('data', (c: Buffer | string) => {
        const s = typeof c === 'string' ? c : outDecoder.write(c)
        if (s) stdoutCbs.forEach((cb) => cb(s))
      })
      child.stderr?.on('data', (c: Buffer | string) => {
        const s = typeof c === 'string' ? c : errDecoder.write(c)
        if (s) stderrCbs.forEach((cb) => cb(s))
      })
      child.on('exit', (code: number) => fireExit({ code: typeof code === 'number' ? code : null, signal: null }))
      // SEC-R110: the pids the wrapper's hook reports (the adapter's own programs)
      child.on('message', (...a: unknown[]) => {
        const m = a[0] as { t?: unknown; pid?: unknown; at?: unknown } | undefined
        if (m && m.t === 'child' && typeof m.pid === 'number' && Number.isSafeInteger(m.pid)) {
          // the hook's own clock reading (a program was created before it); one that is missing or from the future is replaced by the moment the report arrived here
          const arrived = Date.now()
          const at = typeof m.at === 'number' && Number.isSafeInteger(m.at) && m.at <= arrived ? m.at : arrived
          for (const cb of childCbs) cb(m.pid, at)
        }
      })
      child.on('spawn', () => {
        spawned = true
        const pid = child?.pid
        if (typeof pid === 'number') for (const cb of spawnCbs) cb(pid)
        // a Stop that came before the process had started: its tree kill runs now (the process has a pid, and the adapter has not had the time to start anything)
        if (killAsked) carryOutKill()
      })
      child.on('error', (...a: unknown[]) => fireExit({ code: null, signal: null, error: String((a[0] as { message?: string } | undefined)?.message ?? a[0] ?? 'error') }))
    }
    return {
      get pid() {
        return child?.pid
      },
      onSpawn: (cb) => {
        spawnCbs.push(cb)
        if (spawned && typeof child?.pid === 'number') queueMicrotask(() => cb(child!.pid!))
      },
      onChild: (cb) => void childCbs.push(cb),
      write: (chunk) => {
        if (!child || exited) return false
        try {
          child.postMessage({ t: 'w', s: chunk })
          return true
        } catch {
          return false
        }
      },
      onStdout: (cb) => void stdoutCbs.push(cb),
      onStderr: (cb) => void stderrCbs.push(cb),
      onExit: (cb) => void exitCbs.push(cb),
      kill: () => {
        if (!child || exited) return
        if (!spawned && child.pid === undefined) {
          // SEC-R110: not started yet (tens of milliseconds after the fork): there is no pid to take a tree from, and Electron's kill does nothing for a process that has not started. The kill is
          // promised (the run's end, Stop-all and the quit wait for it) and carried out at 'spawn'.
          if (!killAsked) {
            killAsked = true
            promised = deferTreeKill()
          }
          return
        }
        carryOutKill()
      },
      closeStdin: () => {
        try {
          child?.postMessage({ t: 'end' })
        } catch {
          /* ignore */
        }
      },
    }
  }
}

/**
 * The spawner for this process: in Electron's main process a Node script runs in a utility process (the wrapper lives under `wrapperDir`); everything
 * else (a native CLI, plain Node, tests) uses child_process.
 */
export function defaultSpawner(wrapperDir: string): Spawner {
  const electron = electronMain()
  if (!electron) return childProcessSpawner
  const util = utilityProcessSpawner(electron, wrapperDir)
  return (req) => (req.nodeScript ? util(req) : childProcessSpawner(req))
}

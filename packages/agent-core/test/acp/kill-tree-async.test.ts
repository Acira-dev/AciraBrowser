// SPDX-License-Identifier: AGPL-3.0-only
// PENCIL3 (REAL53) + SEC-R109: the hosted agent's Windows tree kill (1) does not hold the main loop (it used to be a synchronous taskkill with a 4 s timeout, two or three times for one Stop), and (2) takes the TREE
// first: `taskkill /T` finds the tree from the live root, so the root's own kill comes only after taskkill ended (killing it at once made taskkill exit 128, read as "already gone", and left the agent's programs running).
// Exit 128 is "gone" only when the root's own handle has reported its exit. A failure, a 128 for a live root, or an attempt past its time is tried once more; after that it is a recorded result (never silent), and the
// root is killed by its HANDLE (never a pid number, which can belong to another program a few seconds later). The real processes are in kill-tree-real-win.test.ts.
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const spawned: Array<{ cmd: string; args: string[]; proc: EventEmitter & { unref: () => void; kill: () => boolean } }> = []
const syncCalls: string[] = []
let spawnThrows = false
vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>()
  return {
    ...real,
    spawn: (cmd: string, args: string[]) => {
      if (spawnThrows) throw new Error('spawn taskkill ENOENT')
      const proc = Object.assign(new EventEmitter(), { unref: () => undefined, kill: () => true })
      spawned.push({ cmd, args, proc })
      return proc
    },
    spawnSync: (cmd: string) => { syncCalls.push(cmd); return { status: 0, error: undefined } },
  }
})
// These tests say "Windows" on any computer, so the finder of the system folder answers as a Windows would (the finder itself and "not there": system-tool.test.ts).
vi.mock('../../src/acp/system-tool', () => ({ systemTool: (name: string) => `C:\\Windows\\System32\\${name}` }))
const { killPidTree, waitTreeKills, setTreeKillLog, TREE_KILL_ATTEMPT_MS } = await import('../../src/acp/proc')

/** A root process as its handle sees it. */
const root = (exited = false) => {
  const r = { exited, kills: 0, killRoot: () => { r.kills++ }, rootExited: () => r.exited }
  return r
}
let pid = 5000
const logged: string[] = []

beforeEach(() => { setTreeKillLog((_p, why) => { logged.push(why) }) })
afterEach(() => { for (const s of [...spawned].reverse()) s.proc.emit('exit', 0); /* no kill of one test stays in flight for the next */ spawned.length = 0; syncCalls.length = 0; logged.length = 0; spawnThrows = false; setTreeKillLog(undefined); vi.useRealTimers(); vi.restoreAllMocks() })

describe('REAL53: the Windows tree kill does not hold the main loop', () => {
  it('starts taskkill beside the loop (no synchronous call) and returns at once', () => {
    const p = ++pid
    killPidTree(p, 'win32', root())
    expect(syncCalls).toEqual([])
    expect(spawned).toHaveLength(1)
    expect(spawned[0]!.cmd).toBe('C:\\Windows\\System32\\taskkill.exe') // by its full path in the system folder, never by its name
    expect(spawned[0]!.args).toEqual(['/pid', String(p), '/T', '/F'])
  })
  it('a second request for the same tree while the first runs does not start another; after it ended a later request is a new kill', () => {
    const p = ++pid
    killPidTree(p, 'win32', root())
    killPidTree(p, 'win32', root())
    expect(spawned).toHaveLength(1)
    spawned[0]!.proc.emit('exit', 0)
    killPidTree(p, 'win32', root())
    expect(spawned).toHaveLength(2)
  })
})

describe('SEC-R109: the tree first, the root only after (by its handle)', () => {
  it('the root is NOT killed when the tree kill starts; it is killed (by handle) only after taskkill ended with 0', () => {
    const r = root()
    killPidTree(++pid, 'win32', r)
    expect(r.kills).toBe(0) // the old order killed it here, so taskkill found no tree
    spawned[0]!.proc.emit('exit', 0)
    expect(r.kills).toBe(1)
  })
  it('never kills by a pid NUMBER on Windows: not when taskkill fails, not when it cannot run, not at the give-up', async () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation((() => true) as never)
    killPidTree(++pid, 'win32', root())
    spawned[0]!.proc.emit('error', new Error('x'))
    spawned[1]!.proc.emit('error', new Error('x'))
    killPidTree(++pid, 'win32', root())
    spawned[2]!.proc.emit('exit', 1)
    spawned[3]!.proc.emit('exit', 1)
    await waitTreeKills()
    expect(kill).not.toHaveBeenCalled()
  })
  it('exit 128 with a root whose handle has reported its exit is "gone": no retry, no root kill, no notice', async () => {
    const p = ++pid
    const r = root(true)
    killPidTree(p, 'win32', r)
    spawned[0]!.proc.emit('exit', 128)
    expect(spawned).toHaveLength(1)
    expect(r.kills).toBe(0)
    expect(await waitTreeKills(p)).toEqual([])
    expect(logged).toEqual([])
  })
  it('exit 128 with a root that was still alive is NOT believed: one retry; a second 128 is a recorded result and the root goes by its handle', async () => {
    const p = ++pid
    const r = root()
    killPidTree(p, 'win32', r)
    spawned[0]!.proc.emit('exit', 128)
    expect(spawned).toHaveLength(2) // the retry
    expect(r.kills).toBe(0)
    spawned[1]!.proc.emit('exit', 128)
    expect(r.kills).toBe(1)
    expect(await waitTreeKills(p)).toEqual(['root_alive'])
    expect(logged).toEqual(['root_alive']) // the host's log has it as well
    expect(await waitTreeKills(p)).toEqual([]) // taken once by the run that asked
  })
  it('a plain failure after the root has already exited is not retried (the retry could only say "not found"): no second taskkill, no notice', async () => {
    const p = ++pid
    const r = root(true)
    killPidTree(p, 'win32', r)
    spawned[0]!.proc.emit('exit', 1)
    expect(spawned).toHaveLength(1)
    expect(r.kills).toBe(0)
    expect(await waitTreeKills(p)).toEqual([])
    expect(logged).toEqual([])
  })
  it('a failure that the retry cures leaves no notice', async () => {
    const p = ++pid
    const r = root()
    killPidTree(p, 'win32', r)
    spawned[0]!.proc.emit('exit', 1)
    expect(spawned).toHaveLength(2)
    spawned[1]!.proc.emit('exit', 0)
    expect(await waitTreeKills(p)).toEqual([])
    expect(r.kills).toBe(1)
  })
  it('taskkill that cannot run (twice) is a recorded result and the root is killed by its handle', async () => {
    spawnThrows = true
    const p = ++pid
    const r = root()
    killPidTree(p, 'win32', r)
    expect(r.kills).toBe(1)
    expect(await waitTreeKills(p)).toEqual(['unavailable'])
  })
  it('an attempt past its time is given up and tried once more; two of them are a recorded give_up and the root goes by its handle', async () => {
    vi.useFakeTimers()
    const p = ++pid
    const r = root()
    killPidTree(p, 'win32', r)
    const first = spawned[0]!
    const killFirst = vi.spyOn(first.proc, 'kill')
    await vi.advanceTimersByTimeAsync(TREE_KILL_ATTEMPT_MS + 10)
    expect(killFirst).toHaveBeenCalled() // the hung taskkill itself is ended
    expect(spawned).toHaveLength(2)
    expect(r.kills).toBe(0)
    await vi.advanceTimersByTimeAsync(TREE_KILL_ATTEMPT_MS + 10)
    expect(r.kills).toBe(1)
    expect(await waitTreeKills(p)).toEqual(['give_up'])
  })
  it('a root that has reported its exit is never killed again by the handle', () => {
    const r = root()
    killPidTree(++pid, 'win32', r)
    r.exited = true
    spawned[0]!.proc.emit('exit', 0)
    expect(r.kills).toBe(0)
  })
  it('waiting for the tree has a limit: a kill still running after it does not hold the caller', async () => {
    vi.useFakeTimers()
    const p = ++pid
    killPidTree(p, 'win32', root())
    let done = false
    void waitTreeKills(p, 500).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(600)
    expect(done).toBe(true)
  })
  it('the wait without a pid (app quit) covers every kill in flight', async () => {
    const a = ++pid
    const b = ++pid
    killPidTree(a, 'win32', root())
    killPidTree(b, 'win32', root())
    let done = false
    void waitTreeKills().then(() => { done = true })
    await Promise.resolve()
    expect(done).toBe(false)
    spawned[0]!.proc.emit('exit', 0)
    await Promise.resolve()
    expect(done).toBe(false)
    spawned[1]!.proc.emit('exit', 0)
    await vi.waitFor(() => expect(done).toBe(true))
  })
  it('without a pid (the utility process has not reported one yet) the root is killed by its handle at once', () => {
    const r = root()
    killPidTree(undefined, 'win32', r)
    expect(r.kills).toBe(1)
    expect(spawned).toHaveLength(0)
  })
})

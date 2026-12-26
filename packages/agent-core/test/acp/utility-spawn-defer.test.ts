// SPDX-License-Identifier: AGPL-3.0-only
// SEC-R110: a Stop that comes before the utility process has reported 'spawn' (no pid yet; Electron's kill does nothing for a process that has not started). The kill is promised (the run's end,
// Stop-all and the quit wait for it, `pendingTreeKillCount`) and carried out when 'spawn' comes; a process that never starts releases the promise. Against a fake utilityProcess.
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const taskkills: Array<{ args: string[]; proc: EventEmitter & { unref: () => void; kill: () => boolean } }> = []
vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>()
  return {
    ...real,
    spawn: (cmd: string, args: string[]) => {
      const proc = Object.assign(new EventEmitter(), { unref: () => undefined, kill: () => true })
      taskkills.push({ args, proc })
      return proc
    },
  }
})
// These tests say "Windows" on any computer, so the finder of the system folder answers as a Windows would (the finder itself and "not there": system-tool.test.ts).
vi.mock('../../src/acp/system-tool', () => ({ systemTool: (name: string) => `C:\\Windows\\System32\\${name}` }))
const { utilityProcessSpawner, pendingTreeKillCount, settleTreeKills } = await import('../../src/acp/proc')

class FakeUtility extends EventEmitter {
  pid: number | undefined = undefined
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  kills = 0
  posted: unknown[] = []
  postMessage(m: unknown): void { this.posted.push(m) }
  kill(): boolean { this.kills++; return this.pid !== undefined }
  start(pid: number): void { this.pid = pid; this.emit('spawn') }
}

let dir: string
let fake: FakeUtility
const spawn = () => utilityProcessSpawner({ utilityProcess: { fork: () => (fake = new FakeUtility()) as never } } as never, dir)({ command: 'x', args: [], env: {}, cwd: dir, platform: 'win32', nodeScript: 'adapter.js' })
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'acira-defer-')) })
afterEach(() => { for (const t of taskkills.splice(0)) t.proc.emit('exit', 0); rmSync(dir, { recursive: true, force: true }) })

describe('SEC-R110: a Stop before the utility process has started', () => {
  it('promises the kill, runs the tree kill at spawn with the real pid, and the promise ends with the kill', async () => {
    const p = spawn()
    p.kill()
    expect(taskkills).toHaveLength(0) // no pid, nothing to walk
    expect(pendingTreeKillCount()).toBe(1) // but the quit, Stop-all and the run's end wait for it
    let settled = false
    void settleTreeKills(undefined, 5_000).then(() => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)
    fake.start(4321)
    expect(taskkills).toHaveLength(1)
    expect(taskkills[0]!.args).toEqual(['/pid', '4321', '/T', '/F'])
    taskkills[0]!.proc.emit('exit', 0)
    await vi.waitFor(() => expect(settled).toBe(true))
    expect(pendingTreeKillCount()).toBe(0)
    expect(fake.kills).toBe(1) // the root goes by its handle, after the tree
  })

  it('a second kill request while promised does not start a second tree kill', () => {
    const p = spawn()
    p.kill()
    p.kill()
    fake.start(4322)
    expect(taskkills).toHaveLength(1)
  })

  it('a process that never starts (it exits first) releases the promise', async () => {
    const p = spawn()
    p.kill()
    expect(pendingTreeKillCount()).toBe(1)
    fake.emit('exit', 1)
    expect(pendingTreeKillCount()).toBe(0)
    expect(taskkills).toHaveLength(0)
  })

  it('a Stop after the start is a normal tree kill at once; no spawn, no kill when nothing asked', () => {
    const p = spawn()
    fake.start(4323)
    expect(taskkills).toHaveLength(0)
    p.kill()
    expect(taskkills).toHaveLength(1)
    expect(taskkills[0]!.args).toEqual(['/pid', '4323', '/T', '/F'])
  })

  it('tells the host the pid at spawn (also to a listener that comes late) and the pids the hook reports', async () => {
    const p = spawn()
    const spawned: number[] = []
    const kids: Array<[number, number]> = []
    p.onSpawn!((pid) => spawned.push(pid))
    p.onChild!((pid, at) => kids.push([pid, at]))
    fake.start(5000)
    const before = Date.now()
    fake.emit('message', { t: 'child', pid: 5001, at: before - 30 })
    fake.emit('message', { t: 'child', pid: 'nope' })
    fake.emit('message', { t: 'other', pid: 5002 })
    // SEC-R111: the hook's own time is passed on; a report without one, or from the future, is dated by the moment it arrived here
    fake.emit('message', { t: 'child', pid: 5003 })
    fake.emit('message', { t: 'child', pid: 5004, at: before + 3_600_000 })
    expect(spawned).toEqual([5000])
    expect(kids.map(([pid]) => pid)).toEqual([5001, 5003, 5004])
    expect(kids[0]![1]).toBe(before - 30)
    for (const [, at] of kids.slice(1)) { expect(at).toBeGreaterThanOrEqual(before); expect(at).toBeLessThanOrEqual(Date.now()) }
    const late: number[] = []
    p.onSpawn!((pid) => late.push(pid))
    await Promise.resolve()
    expect(late).toEqual([5000])
  })
})

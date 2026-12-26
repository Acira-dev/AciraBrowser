// SPDX-License-Identifier: AGPL-3.0-only
// SEC-R110 against REAL Windows processes (skipped elsewhere): the creation time PowerShell reports is a stable identity, a process is ended only while it still is the recorded one, and a
// number handed to another program (here: a wrong creation time) is left alone. The Electron rig (tests/agent-shell/kill-tree-real-electron.mjs) does the same through the real browser.
import { spawn, type ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { PendingKills } from '../../src/acp/pending-kills'
import { createIdentityBatcher, endMatchingProcesses, processCreationTimes, processFacts } from '../../src/acp/proc-identity'

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
const started: ChildProcess[] = []
const sleeper = (): ChildProcess => {
  const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true })
  started.push(c)
  return c
}
afterEach(() => { for (const c of started.splice(0)) { try { c.kill() } catch { /* gone */ } } })
const until = async (f: () => boolean, ms = 8_000): Promise<void> => { const end = Date.now() + ms; while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 50)) }

describe.skipIf(process.platform !== 'win32')('SEC-R110: real process identity (Windows)', () => {
  it('reads a creation time near the start, the same one every time; a pid that is not there is missing, not an error', async () => {
    const before = Date.now()
    const c = sleeper()
    const a = await processCreationTimes([c.pid!, 2_147_483_000])
    const b = await processCreationTimes([c.pid!])
    expect(a).toBeDefined()
    expect(a!.has(2_147_483_000)).toBe(false)
    const created = a!.get(c.pid!)!
    expect(created).toBeGreaterThan(before - 2_000)
    expect(created).toBeLessThan(Date.now() + 1_000)
    expect(b!.get(c.pid!)).toBe(created)
  }, 30_000)

  it('reads the parent and the image name too: the parent is the process that started it', async () => {
    const c = sleeper()
    const facts = await processFacts([c.pid!])
    const f = facts!.get(c.pid!)!
    expect(f.ppid).toBe(process.pid)
    expect(f.name.toLowerCase()).toBe('node.exe')
    expect(f.created).toBeGreaterThan(Date.now() - 20_000)
  }, 30_000)

  it('a wrong parent or a wrong name is "gone" too: the process is not touched (SEC-R111)', async () => {
    const c = sleeper()
    const f = (await processFacts([c.pid!]))!.get(c.pid!)!
    expect((await endMatchingProcesses([{ pid: c.pid!, created: f.created, ppid: process.pid + 1, name: f.name }])).get(c.pid!)).toBe('gone')
    expect((await endMatchingProcesses([{ pid: c.pid!, created: f.created, ppid: f.ppid, name: 'powershell.exe' }])).get(c.pid!)).toBe('gone')
    expect(alive(c.pid!)).toBe(true)
    expect((await endMatchingProcesses([{ pid: c.pid!, created: f.created, ppid: f.ppid, name: f.name }])).get(c.pid!)).toBe('ended')
    await until(() => !alive(c.pid!))
    expect(alive(c.pid!)).toBe(false)
  }, 60_000)

  it('ends the process (and its tree) only while pid AND creation time are the recorded ones', async () => {
    const c = sleeper()
    const created = (await processCreationTimes([c.pid!]))!.get(c.pid!)!
    const wrong = await endMatchingProcesses([{ pid: c.pid!, created: created + 5 }])
    expect(wrong.get(c.pid!)).toBe('gone') // the number now "belongs to another program": not touched
    expect(alive(c.pid!)).toBe(true)
    const right = await endMatchingProcesses([{ pid: c.pid!, created }])
    expect(right.get(c.pid!)).toBe('ended')
    await until(() => !alive(c.pid!))
    expect(alive(c.pid!)).toBe(false)
    const again = await endMatchingProcesses([{ pid: c.pid!, created }])
    expect(again.get(c.pid!)).toBe('gone')
  }, 60_000)

  it('SEC-R111 with real processes: a program started by the agent before it was reported is ended; one started AFTER that moment (a number handed out again) is never accepted or ended', async () => {
    // this test process plays the agent's process (it is the parent of the sleepers and was created long before "its spawn")
    const t = new PendingKills({ platform: 'win32' }).begin({ agent: 'codex', agentName: 'Codex CLI' })
    t.root(process.pid, Date.now())
    const ours = sleeper() // started by "the agent", reported right after
    t.child(ours.pid!, Date.now())
    const reportedAt = Date.now()
    await new Promise((r) => setTimeout(r, 400))
    const foreign = sleeper() // started later: its number is reported with a moment before it existed, as a number handed out again would be
    t.child(foreign.pid!, reportedAt)
    const out = await t.endChildren()
    expect(out).toEqual({ ended: 1, failed: 0, unverified: 0 })
    await until(() => !alive(ours.pid!))
    expect(alive(ours.pid!)).toBe(false)
    expect(alive(foreign.pid!)).toBe(true) // never touched
  }, 60_000)

  it('the batcher asks once for several pids asked together, and says "gone" for one that has ended', async () => {
    const a = sleeper()
    const b = sleeper()
    const ident = createIdentityBatcher()
    const [x, y, z] = await Promise.all([ident(a.pid!), ident(b.pid!), ident(2_147_483_001)])
    expect(typeof x === 'object' && x.created > 0).toBe(true)
    expect(typeof y === 'object' && y.ppid === process.pid).toBe(true)
    expect(z).toBe('gone')
  }, 30_000)
})

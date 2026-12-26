// SPDX-License-Identifier: AGPL-3.0-only
// KILL-REAL (found with Electron's real utility process, tests/agent-shell/kill-tree-real-electron.mjs): the client's kill() used to close the agent's stdin right after it started the
// kill. The utility-process wrapper ends itself on that message, within milliseconds, so the root was gone BEFORE taskkill /T looked for the tree: taskkill said "not found" (128), which is
// read as "the root had exited by itself", no notice was raised, and everything the agent had started stayed running. The kill is the process's end; nothing else is told first.
// Also: the stop-all wait (settleTreeKills) holds until the kills in flight have ended and takes no result, so the run's own notice (waitTreeKills) is not lost.
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'

const spawned: Array<{ proc: EventEmitter & { unref: () => void; kill: () => boolean } }> = []
vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>()
  return {
    ...real,
    spawn: () => {
      const proc = Object.assign(new EventEmitter(), { unref: () => undefined, kill: () => true })
      spawned.push({ proc })
      return proc
    },
  }
})
// These tests say "Windows" on any computer, so the finder of the system folder answers as a Windows would (the finder itself and "not there": system-tool.test.ts).
vi.mock('../../src/acp/system-tool', () => ({ systemTool: (name: string) => `C:\\Windows\\System32\\${name}` }))
const { AcpClient } = await import('../../src/acp/client')
const { killPidTree, settleTreeKills, waitTreeKills } = await import('../../src/acp/proc')
import type { AcpProcess } from '../../src/acp/proc'

afterEach(() => {
  for (const s of [...spawned].reverse()) s.proc.emit('exit', 0)
  spawned.length = 0
})

describe('KILL-REAL: the client kills the process and does nothing else first', () => {
  it('kill() calls the process kill once and never closes its stdin', () => {
    const calls: string[] = []
    const proc: AcpProcess = {
      pid: 4242,
      write: () => true,
      onStdout: () => undefined,
      onStderr: () => undefined,
      onExit: () => undefined,
      kill: () => void calls.push('kill'),
      closeStdin: () => void calls.push('closeStdin'),
    }
    const client = new AcpClient({
      command: 'agent', args: [], env: {}, cwd: '.', clientInfo: { name: 'acira', title: 'Acira', version: 't' },
      handlers: { onUpdate: () => undefined, onPermission: () => undefined, onDenied: () => undefined, onExit: () => undefined },
      spawner: () => proc,
    })
    client.start()
    client.kill()
    expect(calls).toEqual(['kill'])
  })
})

describe('KILL-REAL: settleTreeKills waits for the kills in flight and takes no result', () => {
  const root = () => ({ killRoot: () => undefined, rootExited: () => false })
  it('returns at once when no kill is running', async () => {
    let done = false
    void settleTreeKills(undefined, 5_000).then(() => { done = true })
    await Promise.resolve()
    await Promise.resolve()
    expect(done).toBe(true)
  })
  it('holds until the taskkill has ended, and leaves a recorded result for the run (waitTreeKills still gets it)', async () => {
    const pid = 910_001
    killPidTree(pid, 'win32', root())
    let done = false
    void settleTreeKills(undefined, 5_000).then(() => { done = true })
    await Promise.resolve()
    expect(done).toBe(false)
    // two failures: a recorded result (root_alive: 128 for a root that was still alive, twice)
    spawned[0]!.proc.emit('exit', 128)
    await Promise.resolve()
    spawned[1]!.proc.emit('exit', 128)
    await vi.waitFor(() => expect(done).toBe(true))
    expect(await waitTreeKills(pid, 10)).toEqual(['root_alive'])
  })
  it('has a limit: a kill still running after it does not hold the caller', async () => {
    vi.useFakeTimers()
    try {
      killPidTree(910_002, 'win32', root())
      let done = false
      void settleTreeKills(undefined, 500).then(() => { done = true })
      await vi.advanceTimersByTimeAsync(600)
      expect(done).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

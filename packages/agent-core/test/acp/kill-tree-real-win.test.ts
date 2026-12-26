// SPDX-License-Identifier: AGPL-3.0-only
// SEC-R109, with REAL Windows processes (no mock): a small Node parent with two levels of children, the deepest one ignoring every signal it can. Stop goes through the real path (the spawner's own kill, what the client's
// kill() calls, for BOTH ways the agent is started: child_process and the utility process), and all three processes must be gone within 3 s, checked by pid ONLY because these are this test's own processes. The same at app
// quit (the wait that dispose() does returns when the tree is really gone). And the main loop is never held: the longest stall of the event loop while all of it runs stays under 50 ms.
// The children are DETACHED: Node on Windows puts the children of a Node process in a job object that is closed with the parent (so a plain child dies with its parent and nothing is left to find); a program that
// left that job (a CLI, a shell it started detached) is what only a tree kill reaches, and what the old order (root first) left running. Windows only (the tree kill is a Windows mechanism). The utility process is Electron's: here a real child process stands in for it behind the same interface (pid, kill(), exit event), which is what the ordering
// bug (the root killed before taskkill enumerated its tree) depends on.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { childProcessSpawner, utilityProcessSpawner, waitTreeKills, type AcpProcess, type ElectronLike } from '../../src/acp/proc'

const WIN = process.platform === 'win32'
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

const PARENT = `const { spawn } = require('child_process'); const fs = require('fs'); const path = require('path')
const dir = process.env.TREE_DIR
fs.writeFileSync(path.join(dir, 'parent.pid'), String(process.pid))
spawn(process.execPath, [path.join(dir, 'child.js')], { stdio: 'ignore', windowsHide: true, detached: true, env: process.env })
setInterval(() => {}, 1000)
`
const CHILD = `const { spawn } = require('child_process'); const fs = require('fs'); const path = require('path')
const dir = process.env.TREE_DIR
fs.writeFileSync(path.join(dir, 'child.pid'), String(process.pid))
spawn(process.execPath, [path.join(dir, 'grand.js')], { stdio: 'ignore', windowsHide: true, detached: true, env: process.env })
setInterval(() => {}, 1000)
`
const GRAND = `const fs = require('fs'); const path = require('path')
fs.writeFileSync(path.join(process.env.TREE_DIR, 'grand.pid'), String(process.pid))
for (const sig of ['SIGTERM', 'SIGINT', 'SIGBREAK', 'SIGHUP']) process.on(sig, () => {})
setInterval(() => {}, 1000)
`

let dir = ''
const own: ChildProcess[] = []
const pidsSeen = new Set<number>()
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'acira-tree-'))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'parent.js'), PARENT)
  writeFileSync(join(dir, 'child.js'), CHILD)
  writeFileSync(join(dir, 'grand.js'), GRAND)
})
afterEach(() => {
  // only this test's own processes (their pids were written by them): whatever a failed test left is taken down here
  for (const pid of pidsSeen) if (alive(pid)) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
  pidsSeen.clear()
  for (const c of own.splice(0)) { try { c.kill('SIGKILL') } catch { /* gone */ } }
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  } catch {
    /* Windows keeps a just-ended process's working directory a moment longer: a leftover temp folder is not a failure of the kill */
  }
})

const readPids = async (): Promise<{ parent: number; child: number; grand: number }> => {
  const names = ['parent', 'child', 'grand'] as const
  const until = Date.now() + 15_000
  while (Date.now() < until) {
    if (names.every((n) => existsSync(join(dir, `${n}.pid`)) && readFileSync(join(dir, `${n}.pid`), 'utf8').length > 0)) {
      const out = { parent: 0, child: 0, grand: 0 }
      for (const n of names) {
        out[n] = Number(readFileSync(join(dir, `${n}.pid`), 'utf8'))
        pidsSeen.add(out[n])
      }
      return out
    }
    await sleep(50)
  }
  throw new Error('the test tree did not start')
}

/** The longest stall of the event loop (ms over the 5 ms tick) until `stop()` is called. */
const lagProbe = (): { stop: () => number } => {
  let last = performance.now()
  let worst = 0
  const t = setInterval(() => {
    const now = performance.now()
    worst = Math.max(worst, now - last - 5)
    last = now
  }, 5)
  return { stop: () => { clearInterval(t); return worst } }
}

const startChildProcess = (): AcpProcess =>
  childProcessSpawner({ command: process.execPath, args: [join(dir, 'parent.js')], env: { ...process.env, TREE_DIR: dir }, cwd: dir, platform: 'win32' })

/** A real child process behind Electron's utilityProcess interface (pid, kill(), exit event, pipes). */
const startUtility = (): AcpProcess => {
  const electron: ElectronLike = {
    utilityProcess: {
      fork: (_module, _args, options) => {
        const env = (options?.env ?? {}) as NodeJS.ProcessEnv
        const c = spawn(process.execPath, [String(env.ACIRA_ACP_ENTRY)], { env, cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
        own.push(c)
        return {
          get pid() { return c.pid },
          stdout: c.stdout,
          stderr: c.stderr,
          postMessage: () => undefined,
          kill: () => c.kill('SIGKILL'),
          on: (event: string, cb: (...a: unknown[]) => void) => c.on(event === 'exit' ? 'exit' : event, cb),
        } as never
      },
    },
  }
  return utilityProcessSpawner(electron, join(dir, 'wrapper'))({ command: process.execPath, args: [], env: { ...process.env, TREE_DIR: dir }, cwd: dir, platform: 'win32', nodeScript: join(dir, 'parent.js') })
}

describe.skipIf(!WIN)('SEC-R109: real processes, the whole tree goes (Windows)', () => {
  for (const [way, start] of [['child_process', startChildProcess], ['utility process', startUtility]] as const) {
    it(`Stop (${way}): the parent, its child and the grandchild that ignores signals are all gone within 3 s, and the main loop is never held more than 50 ms`, async () => {
      const proc = start()
      const pids = await readPids()
      expect(new Set([pids.parent, pids.child, pids.grand]).size).toBe(3)
      expect([pids.parent, pids.child, pids.grand].every(alive)).toBe(true)
      const probe = lagProbe()
      const t0 = Date.now()
      proc.kill() // the real path: what AcpClient.kill() calls
      const everyGone = (): boolean => ![pids.parent, pids.child, pids.grand].some(alive)
      while (!everyGone() && Date.now() - t0 < 3_000) await sleep(20)
      const took = Date.now() - t0
      const worst = probe.stop()
      expect(everyGone(), `still alive after ${took} ms: ${[pids.parent, pids.child, pids.grand].filter(alive).join(',')}`).toBe(true)
      expect(took).toBeLessThan(3_000)
      expect(worst).toBeLessThan(50)
      console.log(`[kill-tree-real] ${way}: all three gone in ${took} ms, longest event-loop stall ${worst.toFixed(1)} ms`)
    }, 30_000)

    it(`App quit (${way}): the wait that dispose() does returns when the tree is really gone (nothing to poll for)`, async () => {
      const proc = start()
      const pids = await readPids()
      const probe = lagProbe()
      proc.kill()
      await waitTreeKills() // what AcpHost.dispose() awaits
      const worst = probe.stop()
      expect([pids.parent, pids.child, pids.grand].filter(alive), 'alive right after the quit wait').toEqual([])
      expect(worst).toBeLessThan(50)
    }, 30_000)
  }
})

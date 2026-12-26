// SPDX-License-Identifier: AGPL-3.0-only
// SEC-R110: the hook that runs before the adapter inside the utility process's worker thread reports the pid of every program the adapter starts, and changes nothing else.
// Plain Node here (a worker thread with `--require`, exactly how the wrapper starts the adapter); the real utility process is in the Electron rig.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { UTILITY_HOOK_SOURCE, UTILITY_WRAPPER_SOURCE, ensureUtilityWrapper } from '../../src/acp/proc'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'acira-hook-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

/** Runs `source` as the adapter's entry in a worker with the hook preloaded; resolves with what the main thread was told. */
function runAdapter(file: string, source: string): Promise<{ reported: number[]; times: number[]; own: Array<Record<string, unknown>> }> {
  writeFileSync(join(dir, file), source)
  ensureUtilityWrapper(dir)
  const hook = join(dir, 'acira-acp-hook.v3.cjs')
  return new Promise((resolve, reject) => {
    const reported: number[] = []
    const times: number[] = []
    const own: Array<Record<string, unknown>> = []
    const w = new Worker(join(dir, file), { execArgv: ['--require', hook], stdout: false, stderr: false })
    w.on('message', (m: { t?: string; pid?: number; at?: number } & Record<string, unknown>) => {
      if (m && m.t === 'child' && typeof m.pid === 'number') { reported.push(m.pid); times.push(m.at as number) }
      else own.push(m)
    })
    w.on('error', reject)
    w.on('exit', () => resolve({ reported, times, own }))
  })
}

describe('SEC-R110: the hook reports the adapter\'s own programs', () => {
  it('is written next to the wrapper, which loads it with --require in the adapter\'s worker', () => {
    ensureUtilityWrapper(dir)
    expect(UTILITY_WRAPPER_SOURCE).toContain("execArgv = ['--require', hook]")
    expect(UTILITY_WRAPPER_SOURCE).toContain("m.t === 'child'")
    expect(UTILITY_HOOK_SOURCE).toContain('acira-acp-hook v3')
  })

  it('a CommonJS adapter: spawn and execFile are reported with the real pid, and the call itself is unchanged', async () => {
    const began = Date.now()
    const { reported, times, own } = await runAdapter('adapter.cjs', `
      const { spawn, execFile } = require('node:child_process')
      const { parentPort } = require('node:worker_threads')
      const a = spawn(process.execPath, ['-e', 'process.stdout.write("hi")'], { stdio: ['ignore', 'pipe', 'ignore'] })
      let out = ''
      a.stdout.on('data', (d) => { out += d })
      a.on('close', (code) => {
        const b = execFile(process.execPath, ['-e', '0'], (err) => {
          parentPort.postMessage({ spawnPid: a.pid, execPid: b.pid, out, code, err: err ? String(err) : null })
        })
      })
    `)
    const mine = own[0] as { spawnPid: number; execPid: number; out: string; code: number; err: string | null }
    expect(mine.out).toBe('hi')
    expect(mine.code).toBe(0)
    expect(mine.err).toBeNull()
    expect(reported).toContain(mine.spawnPid)
    expect(reported).toContain(mine.execPid)
    // SEC-R111: each report carries the hook's own clock reading at the moment the program started (a program is created before it)
    expect(times).toHaveLength(reported.length)
    for (const at of times) { expect(Number.isSafeInteger(at)).toBe(true); expect(at).toBeGreaterThanOrEqual(began); expect(at).toBeLessThanOrEqual(Date.now()) }
  }, 30_000)

  it('an ES-module adapter (named imports of node:child_process): spawn is reported too', async () => {
    const { reported, own } = await runAdapter('adapter.mjs', `
      import { spawn } from 'node:child_process'
      import { parentPort } from 'node:worker_threads'
      const a = spawn(process.execPath, ['-e', '0'], { stdio: 'ignore' })
      a.on('close', () => parentPort.postMessage({ pid: a.pid }))
    `)
    expect(reported).toContain((own[0] as { pid: number }).pid)
  }, 30_000)

  it('a program that cannot be started is not reported and the adapter still gets its error', async () => {
    const { reported, own } = await runAdapter('adapter2.cjs', `
      const { spawn } = require('node:child_process')
      const { parentPort } = require('node:worker_threads')
      const a = spawn('acira-no-such-program-' + process.pid, [], { stdio: 'ignore' })
      a.on('error', (e) => parentPort.postMessage({ code: e.code, pid: a.pid ?? null }))
    `)
    expect(own[0]).toEqual({ code: 'ENOENT', pid: null })
    expect(reported).toEqual([])
  }, 30_000)
})

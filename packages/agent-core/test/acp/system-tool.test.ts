// SPDX-License-Identifier: AGPL-3.0-only
// The hosted agents' Windows tree kill starts taskkill by its FULL path in the system folder. Three things
// are held here: the finder (src/acp/system-tool.ts) answers with the full path or with nothing; both kills (proc.ts killPidTree, launch.ts killProcessTree) hand that path to the start; and
// when there is no such file nothing is started by name: the kill does what it does when taskkill cannot run (the root goes by its handle, the result is recorded).
// No real program is started here. 
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'

const spawned: Array<{ cmd: string; args: string[]; proc: EventEmitter & { unref: () => void; kill: () => boolean } }> = []
vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>()
  return {
    ...real,
    spawn: (cmd: string, args: string[]) => {
      const proc = Object.assign(new EventEmitter(), { unref: () => undefined, kill: () => true })
      spawned.push({ cmd, args, proc })
      return proc
    },
  }
})
let tool: string | undefined = 'C:\\Windows\\System32\\taskkill.exe'
const asked: string[] = []
vi.mock('../../src/acp/system-tool', async (orig) => {
  const real = await orig<typeof import('../../src/acp/system-tool')>()
  return { ...real, systemTool: (name: string, seams?: Parameters<typeof real.systemTool>[1]) => (seams ? real.systemTool(name, seams) : (asked.push(name), tool)) }
})
const { systemTool } = await import('../../src/acp/system-tool')
const { killPidTree, waitTreeKills, setTreeKillLog } = await import('../../src/acp/proc')
const { killProcessTree } = await import('../../src/acp/launch')

afterEach(() => { for (const s of [...spawned].reverse()) s.proc.emit('exit', 0); spawned.length = 0; asked.length = 0; tool = 'C:\\Windows\\System32\\taskkill.exe'; setTreeKillLog(undefined) })

/** A Windows whose kernel link names `sys`, with these files in it. */
const windows = (sys: string, files: string[]) => ({ platform: 'win32' as const, realpath: () => `\\\\?\\${sys}`, exists: (file: string) => files.map((f) => `${sys}\\${f}`.toLowerCase()).includes(file.toLowerCase()), report: () => ({}) })

describe('the finder: a program of the system folder by its full path, or nothing', () => {
  it('taskkill.exe in the folder the machine itself names', () => {
    expect(systemTool('taskkill.exe', windows('C:\\Windows\\System32', ['ntdll.dll', 'taskkill.exe']))).toBe('C:\\Windows\\System32\\taskkill.exe')
    expect(systemTool('taskkill.exe', windows('D:\\WINNT\\System32', ['ntdll.dll', 'taskkill.exe']))).toBe('D:\\WINNT\\System32\\taskkill.exe')
  })
  it('no environment variable moves it', () => {
    const before = process.env.SystemRoot
    process.env.SystemRoot = 'E:\\Elsewhere'
    try { expect(systemTool('taskkill.exe', windows('C:\\Windows\\System32', ['ntdll.dll', 'taskkill.exe']))).toBe('C:\\Windows\\System32\\taskkill.exe') } finally { if (before === undefined) delete process.env.SystemRoot; else process.env.SystemRoot = before }
  })
  it('the file is not there: nothing, never the bare name', () => {
    expect(systemTool('taskkill.exe', windows('C:\\Windows\\System32', ['ntdll.dll']))).toBeUndefined()
  })
  it('a link that does not lead to a system folder is not followed; the loaded modules say where Windows is', () => {
    const odd = { platform: 'win32' as const, realpath: () => '\\\\?\\C:\\Users\\Public\\x', exists: (file: string) => ['c:\\windows\\system32\\taskkill.exe'].includes(file.toLowerCase()), report: () => ({ sharedObjects: ['C:\\Windows\\System32\\ntdll.dll'] }) }
    expect(systemTool('taskkill.exe', odd)).toBe('C:\\Windows\\System32\\taskkill.exe')
    expect(systemTool('taskkill.exe', { ...odd, report: () => ({}), exists: () => false })).toBeUndefined()
  })
  it('only a plain program name; elsewhere than Windows there is none', () => {
    const win = windows('C:\\Windows\\System32', ['ntdll.dll', 'taskkill.exe'])
    for (const name of ['taskkill', '..\\taskkill.exe', 'x\\taskkill.exe', 'C:\\Tools\\taskkill.exe', 'taskkill.exe ', '']) expect(systemTool(name, win), name).toBeUndefined()
    expect(systemTool('taskkill.exe', { ...win, platform: 'darwin' })).toBeUndefined()
    expect(systemTool('taskkill.exe', { ...win, platform: 'linux' })).toBeUndefined()
  })
})

describe('both tree kills start taskkill by that full path', () => {
  it('killPidTree (the hosted agent\'s tree)', () => {
    killPidTree(7101, 'win32', { killRoot: () => undefined, rootExited: () => false })
    expect(asked).toEqual(['taskkill.exe'])
    expect(spawned.map((s) => s.cmd)).toEqual(['C:\\Windows\\System32\\taskkill.exe'])
    expect(spawned[0]!.args).toEqual(['/pid', '7101', '/T', '/F'])
  })
  it('killProcessTree (a probe\'s child)', () => {
    const kill = vi.fn()
    killProcessTree({ pid: 7102, exitCode: null, signalCode: null, kill } as never, 'win32')
    expect(spawned.map((s) => s.cmd)).toEqual(['C:\\Windows\\System32\\taskkill.exe'])
    expect(spawned[0]!.args).toEqual(['/pid', '7102', '/T', '/F'])
    expect(kill).not.toHaveBeenCalled() // the tree first; the root only when taskkill did not take it
  })
})

describe('no taskkill in the system folder: nothing is started by name', () => {
  it('killPidTree: no start at all, the root goes by its handle, and the result is recorded as "unavailable"', async () => {
    tool = undefined
    const logged: string[] = []
    setTreeKillLog((_pid, why) => { logged.push(why) })
    let kills = 0
    killPidTree(7103, 'win32', { killRoot: () => { kills++ }, rootExited: () => false })
    expect(spawned).toEqual([])
    expect(kills).toBe(1)
    expect(await waitTreeKills(7103)).toEqual(['unavailable'])
    expect(logged).toEqual(['unavailable'])
    expect(asked).toEqual(['taskkill.exe', 'taskkill.exe']) // asked again for the second try, as a start that fails is tried again
  })
  it('killProcessTree: no start at all, the child is ended by its own handle', () => {
    tool = undefined
    const kill = vi.fn()
    killProcessTree({ pid: 7104, exitCode: null, signalCode: null, kill } as never, 'win32')
    expect(spawned).toEqual([])
    expect(kill).toHaveBeenCalledWith('SIGKILL')
  })
  it('Mac and Linux are as they were: the process group is ended, the finder is not asked', () => {
    const kill = vi.fn(), group = vi.spyOn(process, 'kill').mockImplementation(() => true)
    try {
      killProcessTree({ pid: 7105, exitCode: null, signalCode: null, kill } as never, 'darwin')
      killProcessTree({ pid: 7106, exitCode: null, signalCode: null, kill } as never, 'linux')
      expect(group.mock.calls).toEqual([[-7105, 'SIGKILL'], [-7106, 'SIGKILL']])
      expect(asked).toEqual([])
      expect(spawned).toEqual([])
    } finally { group.mockRestore() }
  })
})

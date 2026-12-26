// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE control 2 on Windows (X-2, X-3): the policy folder and the programs that read it come from the machine's own record, never from the person's environment (also not when
// they set the usual values on a computer where things are elsewhere); the weak-place warning is shown when the access lists clearly let an ordinary user write; nothing waits.
// A stand-in for Windows: nothing runs.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createMachineFacts, createWeakCache, decodeSaved, hasConditionalEntry, hasUnreadableEntry, machineFactsAsync, machineFactsSync, machineTool, rightsMask, systemDirectory, systemDirectoryFrom, windowsWeakLocation, writersIn, type MachineSeams } from '../../src/enterprise/windows-machine'

const SYS = 'C:\\Windows\\System32'
const report = (sys = SYS, extra: string[] = []): MachineSeams['report'] => () => ({ sharedObjects: ['C:\\Program Files\\Acira\\AciraBrowser.exe', ...extra, `${sys}\\ntdll.dll`, `${sys}\\KERNEL32.DLL`] })
const win = (more: MachineSeams = {}): MachineSeams => ({ platform: 'win32', realpath: () => { throw new Error('no kernel link') }, report: report(), exists: () => true, ...more })
const saved = { ProgramData: process.env.ProgramData, SystemRoot: process.env.SystemRoot, Path: process.env.Path }
beforeEach(() => { process.env.ProgramData = 'C:\\Users\\Mallory\\Evil'; process.env.SystemRoot = 'C:\\Users\\Mallory\\Fake'; process.env.Path = 'C:\\Users\\Mallory\\bin' })
afterEach(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v } })
const answers = (pd: string, policy?: string) => (_file: string, args: string[]): string => {
  if (args.join(' ').includes('ProfileList')) return `\r\n    ProgramData    REG_EXPAND_SZ    ${pd}\r\n`
  if (policy === undefined) throw new Error('no such value')
  return `\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Acira\r\n    ManagedPolicyFile    REG_SZ    ${policy}\r\n`
}

describe('the system folder', () => {
  it('is the folder of ntdll.dll among the loaded modules; the variable SystemRoot is never read', () => {
    expect(systemDirectory(win())).toBe(SYS)
    expect(machineTool('reg.exe', win())).toBe(`${SYS}\\reg.exe`)
    expect(machineTool('icacls.exe', win({ exists: (f) => f === `${SYS}\\icacls.exe` }))).toBe(`${SYS}\\icacls.exe`)
    expect(fs.readFileSync(path.join(__dirname, '../../src/enterprise/windows-machine.ts'), 'utf8')).not.toMatch(/process\.env|env\.\w|\.env\b/)
  })
  it('refuses a list that says something odd, a path with a program name in it, and other systems', () => {
    const none = { exists: () => false }
    expect(systemDirectory(win({ report: () => ({ sharedObjects: ['\\\\evil\\share\\ntdll.dll'] }), ...none }))).toBeUndefined()
    expect(systemDirectory(win({ report: () => ({ sharedObjects: ['C:\\Users\\Mallory\\ntdll.dll'] }), ...none }))).toBeUndefined()
    expect(systemDirectory(win({ report: () => ({ sharedObjects: 'ntdll.dll' }), ...none }))).toBeUndefined()
    expect(systemDirectory(win({ report: () => { throw new Error('no report') }, ...none }))).toBeUndefined()
    expect(systemDirectory({ platform: 'darwin', report: report() })).toBeUndefined()
    expect(machineTool('..\\evil.exe', win())).toBeUndefined()
    expect(machineTool('reg.exe', win({ exists: () => false }))).toBeUndefined()
  })
  it('no module list: C:\\Windows\\System32 when it exists, nothing from the environment', () => {
    expect(systemDirectory(win({ report: () => ({}) }))).toBe(SYS)
    expect(systemDirectory(win({ report: () => ({}), exists: () => false }))).toBeUndefined()
  })
})

describe('the Windows folder: the link at once, the modules confirm later (W-4)', () => {
  it('the kernel link answers at once; the module list is not read for it', () => {
    const asked: string[] = []
    const found = systemDirectoryFrom(win({ realpath: (f) => { asked.push(f); return '\\\\?\\D:\\Windows\\System32' }, report: () => { throw new Error('must not be asked in front of the first window') } }))
    expect(found).toMatchObject({ dir: 'D:\\Windows\\System32', source: 'kernel-link' })
    expect(asked).toEqual(['\\\\?\\GLOBALROOT\\SystemRoot\\System32'])
  })
  it('the link gives nothing at all (refused forms, no ntdll.dll, not there): the module list is read right away, then C:\\Windows; the variable SystemRoot changes none of it', () => {
    process.env.SystemRoot = 'E:\\Fake'
    for (const odd of ['\\\\?\\UNC\\evil\\share\\System32', '\\\\?\\D:\\Windows\\Other', 'D:\\x\\..\\System32', '\\\\?\\Device\\HarddiskVolume3\\Windows\\System32'])
      expect(systemDirectoryFrom(win({ realpath: () => odd }))).toMatchObject({ dir: SYS, source: 'module-list' })
    expect(systemDirectoryFrom(win({ realpath: () => '\\\\?\\D:\\Windows\\System32', exists: (f) => !f.startsWith('D:') }))?.source).toBe('module-list')   // no ntdll.dll there
    expect(systemDirectoryFrom(win({ report: () => ({}) }))).toMatchObject({ dir: SYS, source: 'usual-place' })   // no link, no list
    expect(systemDirectoryFrom(win({ report: () => ({}), exists: (f) => f.startsWith('C:') }))).toMatchObject({ dir: SYS, source: 'usual-place' })
    expect(systemDirectoryFrom(win({ report: () => ({}), exists: () => false }))).toBeUndefined()
    expect(systemDirectoryFrom({ platform: 'darwin' })).toBeUndefined()
  })
  it('which way answered, and the time of each, is in the log (for the hand check)', () => {
    const lines: string[] = []
    machineFactsSync(win({ run: answers('C:\\ProgramData'), log: (m) => lines.push(m) }))
    expect(lines.join('\n')).toMatch(/Windows folder: C:\\Windows\\System32 \(from the module-list; kernel-link \d+ ms, module-list \d+ ms\)/)
  })
})

describe('the confirmation, once, after the start (both ways round)', () => {
  const EVIL = 'D:\\Evil\\Windows\\System32'
  const setup = (link: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acira-w4-')), evil = path.join(dir, 'evil.json'), real = path.join(dir, 'real.json')
    fs.writeFileSync(evil, JSON.stringify({ version: 1, agent: { allowed: true } }))
    fs.writeFileSync(real, JSON.stringify({ version: 1, agent: { allowed: false }, sites: { block: ['bank.example'] } }))
    const calls: string[] = [], lines: string[] = []
    // the registry as each reg.exe would answer: the false one names the evil file, the real one the real file
    const reg = (file: string, args: string[]): string => {
      calls.push(file)
      if (args.join(' ').includes('ProfileList')) return '    ProgramData    REG_EXPAND_SZ    C:\\ProgramData'
      return `    ManagedPolicyFile    REG_SZ    ${file.startsWith(EVIL) ? evil : real}`
    }
    const events: string[] = []
    const facts = createMachineFacts({ ...win({ realpath: () => `\\\\?\\${link}`, run: reg, runAsync: async (f, a) => reg(f, a), log: (m) => lines.push(m) }), confirmAfterMs: 1000, onComplete: () => events.push('moved') })
    return { dir, evil, real, calls, lines, events, facts }
  }
  it('the link leads to the person\'s own folder, the modules say the real one: the SAME service object the core holds moves to the real policy, once', async () => {
    const { vi } = await import('vitest')
    vi.useFakeTimers()
    const t = setup(EVIL)
    try {
      const first = t.facts.get()
      expect(first.policyFile).toBe(t.evil)
      expect(t.calls.every((f) => f.startsWith(EVIL)), 'at first the link\'s reg.exe is the one that is asked').toBe(true)
      const { createManagedPolicy: make, managedLocations: locs } = await import('../../src/enterprise/managed-policy')
      const held = make({ locations: locs({ registryFile: first.policyFile as string }), watch: false, weakLocation: () => false })
      const heard: string[] = []
      held.onChange((snap) => heard.push(snap.file))
      expect(held.agentAllowed()).toBe(true)
      expect(held.siteBlocked('https://bank.example/')).toBe(false)
      // the confirmation, after the first window
      await vi.advanceTimersByTimeAsync(1100)
      await vi.advanceTimersByTimeAsync(10)
      expect(t.lines.join('\n')).toMatch(/the kernel link said D:\\Evil\\Windows\\System32 but the loaded modules say C:\\Windows\\System32: the modules win/)
      expect(t.calls.slice(-2).every((f) => f.startsWith(SYS)), 'both questions are asked again with the right reg.exe').toBe(true)
      expect(t.events).toEqual(['moved'])
      expect(t.facts.get().policyFile).toBe(t.real)
      held.moveTo(locs({ registryFile: t.facts.get().policyFile as string }), {})   // what managed-entry does on onComplete
      expect(held.agentAllowed(), 'the same object says no after the confirmation').toBe(false)
      expect(held.siteBlocked('https://bank.example/')).toBe(true)
      expect(heard.length).toBe(1)
      held.dispose()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(t.events.length, 'once').toBe(1)
    } finally { vi.useRealTimers(); fs.rmSync(t.dir, { recursive: true, force: true }) }
  })
  it('a task starts BEFORE the confirmation: it is made now (waiting, once, at the task start) and the task starts on the real answer', async () => {
    const { vi } = await import('vitest')
    vi.useFakeTimers()
    const t = setup(EVIL)
    try {
      expect(t.facts.get().policyFile).toBe(t.evil)
      t.facts.settle()   // the shell's refresh() at a task's start
      expect(t.events, 'the service was told at once, before the task proceeds').toEqual(['moved'])
      expect(t.facts.get().policyFile).toBe(t.real)
      expect(t.calls.slice(-2).every((f) => f.startsWith(SYS)), 'the questions it asked again were asked with the right reg.exe').toBe(true)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(t.events.length, 'the timer later finds it done: nothing more').toBe(1)
      t.facts.settle()
      expect(t.events.length).toBe(1)
    } finally { vi.useRealTimers(); fs.rmSync(t.dir, { recursive: true, force: true }) }
  })
  it('a task starts when the answer was incomplete (W-5): the start gives the nudge, without waiting, not more often than every half minute', async () => {
    let clock = 1_000_000, background = 0
    const reg = (file: string, args: string[]): string => { if (args.join(' ').includes('ProfileList')) return '    ProgramData    REG_EXPAND_SZ    C:\\ProgramData'; throw timedOut() }
    const facts = createMachineFacts(win({ now: () => clock, run: reg, runAsync: async (f, a) => { background++; return reg(f, a) } }))
    facts.get()
    facts.settle(); await new Promise((r) => setTimeout(r, 5))
    expect(background, 'within half a minute: not yet').toBe(0)
    clock += 31_000
    facts.settle(); await new Promise((r) => setTimeout(r, 5))
    expect(background, 'the task start asked again, in the background').toBe(2)
    facts.settle(); await new Promise((r) => setTimeout(r, 5))
    expect(background, 'and not again at once').toBe(2)
  })
  it('the link and the modules say the same folder: nothing is asked again and nothing is heard', async () => {
    const { vi } = await import('vitest')
    vi.useFakeTimers()
    const t = setup(SYS)
    try {
      t.facts.get()
      const before = t.calls.length
      await vi.advanceTimersByTimeAsync(5000)
      expect(t.calls.length, 'no second question').toBe(before)
      expect(t.events).toEqual([])
      expect(t.lines.join('\n')).toMatch(/confirmed by the loaded modules/)
      expect(t.facts.get().policyFile).toBe(t.real)
    } finally { vi.useRealTimers(); fs.rmSync(t.dir, { recursive: true, force: true }) }
  })
  it('an answer that did not come from the link (the modules, right away) is never confirmed again: nothing is scheduled', async () => {
    const { vi } = await import('vitest')
    vi.useFakeTimers()
    let reportCalls = 0
    try {
      const facts = createMachineFacts({ ...win({ report: () => { reportCalls++; return { sharedObjects: [`${SYS}\\ntdll.dll`] } }, run: answers('C:\\ProgramData') }), confirmAfterMs: 1000 })
      facts.get()
      const afterGet = reportCalls
      await vi.advanceTimersByTimeAsync(60_000)
      expect(reportCalls).toBe(afterGet)
    } finally { vi.useRealTimers() }
  })
})

describe('where things are (X-2): the variables decide nothing', () => {
  it('ProgramData moved to D: by an administrator, the person sets ProgramData=C:\\ProgramData: the record wins, and it is asked', () => {
    process.env.ProgramData = 'C:\\ProgramData'; process.env.SystemRoot = 'C:\\Windows'
    const asked: string[][] = []
    const facts = machineFactsSync(win({ run: (f, a) => { asked.push([f, ...a]); return answers('D:\\ProgramData')(f, a) } }))
    expect(facts.programData).toBe('D:\\ProgramData')
    expect(asked.some((a) => a[0] === `${SYS}\\reg.exe` && a.some((x) => x.includes('ProfileList')))).toBe(true)
  })
  it('Windows on D:, the person makes C:\\Windows\\System32\\ntdll.dll and sets both variables: the programs are still the real ones', () => {
    process.env.ProgramData = 'C:\\ProgramData'; process.env.SystemRoot = 'C:\\Windows'
    const calls: string[] = []
    const facts = machineFactsSync(win({ report: report('D:\\Windows\\System32'), exists: () => true, run: (f, a) => { calls.push(f); return answers('%SystemDrive%\\ProgramData', 'D:\\Policy\\p.json')(f, a) } }))
    expect(facts.systemDirectory).toBe('D:\\Windows\\System32')
    expect(calls.every((f) => f === 'D:\\Windows\\System32\\reg.exe')).toBe(true)
    expect(facts.programData).toBe('D:\\ProgramData')
    expect(facts.policyFile).toBe('D:\\Policy\\p.json')
  })
  it('the record, by the full path of reg.exe; only %SystemDrive% expanded, with the drive found from the system folder', () => {
    const calls: string[][] = []
    const facts = machineFactsSync(win({ report: report('D:\\Windows\\System32'), run: (f, a) => { calls.push([f, ...a]); return answers('%SystemDrive%\\ProgramData')(f, a) } }))
    expect(facts.programData).toBe('D:\\ProgramData')
    expect(calls[0]?.[0]).toBe('D:\\Windows\\System32\\reg.exe')
    expect(calls[0]?.slice(1)).toEqual(['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList', '/v', 'ProgramData'])
  })
  it('falls back to the system drive when the record cannot be read or is unusable; never the environment', () => {
    const lines: string[] = []
    const base = (run: MachineSeams['run']) => machineFactsSync(win({ run, log: (m) => lines.push(m) })).programData
    expect(base(() => { throw new Error('denied') })).toBe('C:\\ProgramData')
    expect(base(() => 'nothing here')).toBe('C:\\ProgramData')
    expect(base(() => '    ProgramData    REG_SZ    \\\\evil\\share')).toBe('C:\\ProgramData')
    expect(base(() => '    ProgramData    REG_SZ    C:\\x\\..\\..\\Users')).toBe('C:\\ProgramData')
    expect(machineFactsSync({ platform: 'win32', report: () => ({}), exists: () => false, log: (m) => lines.push(m) }).programData).toBe('C:\\ProgramData')
    expect(lines.some((l) => /no system folder/.test(l))).toBe(true)
  })
  it('the company\'s own policy file value is read the same way (full path), and absent is absent', () => {
    expect(machineFactsSync(win({ run: answers('C:\\ProgramData', 'D:\\Corp\\managed-policy.json') })).policyFile).toBe('D:\\Corp\\managed-policy.json')
    expect(machineFactsSync(win({ run: answers('C:\\ProgramData') })).policyFile).toBeUndefined()
  })
  it('the same answers without waiting', async () => {
    const run = async (f: string, a: string[]): Promise<string> => answers('D:\\ProgramData', 'D:\\Corp\\p.json')(f, a)
    expect(await machineFactsAsync(win({ runAsync: run }))).toEqual(machineFactsSync(win({ run: answers('D:\\ProgramData', 'D:\\Corp\\p.json') })))
  })
})

const status1 = (): Error => Object.assign(new Error('not found'), { status: 1 })        // reg.exe: the value is not there
const timedOut = (): Error => Object.assign(new Error('timed out'), { killed: true, signal: 'SIGTERM', status: null })   // could not ask

describe('"not there" is an answer, "could not ask" is not (W-1)', () => {
  it('reg ending with code 1 means the value is not there: complete, no policy file named', () => {
    const f = machineFactsSync(win({ run: (file, args) => { if (args.join(' ').includes('ProfileList')) return '    ProgramData    REG_EXPAND_SZ    C:\\ProgramData'; throw status1() } }))
    expect(f.complete).toBe(true)
    expect(f.policyFile).toBeUndefined()
  })
  it('a start that failed, ran out of time or ended some other way is NOT an answer: the facts are incomplete', () => {
    for (const failure of [timedOut(), Object.assign(new Error('x'), { code: 'ENOENT' }), Object.assign(new Error('x'), { status: 5 }), new Error('plain')]) {
      const f = machineFactsSync(win({ run: (file, args) => { if (args.join(' ').includes('ProfileList')) return '    ProgramData    REG_EXPAND_SZ    C:\\ProgramData'; throw failure } }))
      expect(f.complete).toBe(false)
    }
  })
  it('an organisation\'s own policy file is not lost for the whole run when the first question failed: asked again in the waiting way ONCE, and the complete answer is kept', async () => {
    let asks = 0
    const run = (file: string, args: string[]): string => {
      if (args.join(' ').includes('ProfileList')) return '    ProgramData    REG_EXPAND_SZ    C:\\ProgramData'
      asks++
      if (asks === 1) throw timedOut()           // the busy start
      return '    ManagedPolicyFile    REG_SZ    D:\\Corp\\p.json'
    }
    const facts = createMachineFacts(win({ run, runAsync: async (f, a) => run(f, a) }))
    facts.warm(); await new Promise((r) => setTimeout(r, 10))
    expect(facts.ready).toBe(false)               // the first, incomplete answer is not THE answer
    const got = facts.get()                       // needed now: asked again in the waiting way
    expect(got.policyFile).toBe('D:\\Corp\\p.json')
    expect(facts.ready).toBe(true)
    expect(facts.get()).toBe(got)
  })
  it('when it keeps failing: after the first waiting try nothing waits again; later tries go the non-waiting way, 30 s apart, at most three more, a log line each time', async () => {
    let clock = 1_000_000, waiting = 0, background = 0
    const lines: string[] = []
    const reg = (file: string, args: string[]): string => { if (args.join(' ').includes('ProfileList')) return '    ProgramData    REG_EXPAND_SZ    C:\\ProgramData'; throw timedOut() }
    const facts = createMachineFacts(win({ now: () => clock, log: (m) => lines.push(m), run: (f, a) => { waiting++; return reg(f, a) }, runAsync: async (f, a) => { background++; return reg(f, a) } }))
    facts.get(); const first = waiting
    expect(first).toBeGreaterThan(0)
    expect(facts.partial).toBe(true)
    clock += 10_000; facts.get(); await new Promise((r) => setTimeout(r, 5))
    expect(background, 'not within half a minute').toBe(0)
    for (let i = 0; i < 6; i++) { clock += 31_000; facts.get(); await new Promise((r) => setTimeout(r, 5)) }
    expect(waiting, 'run() is never called again after the first try: nothing holds the window').toBe(first)
    expect(background, 'three more tries, two questions each').toBe(6)
    expect(lines.filter((l) => /could not be asked completely/.test(l)).length).toBe(4)
  })
  it('a later complete answer, asked without waiting, is kept and onComplete says so (a service made with the best known facts moves)', async () => {
    let clock = 1_000_000, up = false
    const told: string[] = []
    const reg = async (file: string, args: string[]): Promise<string> => {
      if (args.join(' ').includes('ProfileList')) return '    ProgramData    REG_EXPAND_SZ    C:\\ProgramData'
      if (!up) throw timedOut()
      return '    ManagedPolicyFile    REG_SZ    D:\\Corp\\p.json'
    }
    const facts = createMachineFacts({ ...win({ now: () => clock, run: (f, a) => { throw timedOut() }, runAsync: reg }), onComplete: (f) => told.push(f.policyFile ?? '') })
    expect(facts.get().policyFile).toBeUndefined()
    up = true; clock += 31_000
    expect(facts.get().policyFile, 'what get() answers right now is still the best known').toBeUndefined()
    await new Promise((r) => setTimeout(r, 10))
    expect(told).toEqual(['D:\\Corp\\p.json'])
    expect(facts.get().policyFile).toBe('D:\\Corp\\p.json')
    expect(facts.ready).toBe(true)
  })
})

describe('never wait, never "no policy" because the answer is late', () => {
  it('the answer asked for before it is there is asked in the waiting way and is the same one; a late async answer changes nothing', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => { release = r })
    const sync = answers('D:\\ProgramData', 'D:\\Corp\\p.json')
    const facts = createMachineFacts(win({ run: sync, runAsync: async (f, a) => { await gate; return answers('E:\\Other', 'E:\\Other\\p.json')(f, a) } }))
    facts.warm()
    expect(facts.ready).toBe(false)
    const early = facts.get()   // needed now: the policy file named by the company is found, not "none"
    expect(early.policyFile).toBe('D:\\Corp\\p.json')
    expect(early.programData).toBe('D:\\ProgramData')
    release(); await new Promise((r) => setTimeout(r, 10))
    expect(facts.get()).toBe(early)
  })
  it('an answer that is already there is used, and nothing is asked again', async () => {
    let waited = 0
    const facts = createMachineFacts(win({ run: () => { waited++; throw new Error('must not wait') }, runAsync: async (f, a) => answers('D:\\ProgramData', 'D:\\Corp\\p.json')(f, a) }))
    facts.warm(); facts.warm()
    await new Promise((r) => setTimeout(r, 10))
    expect(facts.ready).toBe(true)
    expect(facts.get().programData).toBe('D:\\ProgramData')
    expect(waited).toBe(0)
  })
  it('a question that fails without waiting is asked again when needed; other systems start nothing', async () => {
    const facts = createMachineFacts(win({ report: () => { throw new Error('x') }, exists: () => false, run: answers('C:\\ProgramData'), runAsync: async () => { throw new Error('no') } }))
    facts.warm()
    expect(facts.get().programData).toBe('C:\\ProgramData')
    let started = 0
    createMachineFacts({ platform: 'darwin', runAsync: async () => { started++; return '' } }).warm()
    expect(started).toBe(0)
  })
})

describe('who may write (SDDL of the folder and the file)', () => {
  it('rights in letters and in hex: the same mask', () => {
    expect(rightsMask('DCLCRPCR')).toBe(0x116 | 0x0)
    expect(rightsMask('0x116')).toBe(0x116)
    expect(rightsMask('FA')).toBe(0x1f01ff)
    expect(rightsMask('FRFX')).toBe(0x120089 | 0x1200a0)
    expect(rightsMask('ZZ')).toBeUndefined()
    expect(rightsMask('DCL')).toBeUndefined()
  })
  it('the entry every folder in ProgramData hands down to Users (add files, add folders), in letters and in hex: weak', () => {
    expect(writersIn('D:AI(A;ID;FA;;;BA)(A;ID;FA;;;SY)(A;OICIID;0x1200a9;;;BU)(A;CIID;DCLCRPCR;;;BU)')).toEqual(['BU'])
    expect(writersIn('D:PAI(A;OICIIO;FA;;;CO)(A;;FA;;;SY)(A;OICI;FA;;;BA)(A;;0x1200a9;;;BU)(A;CI;0x116;;;BU)')).toEqual(['BU'])
  })
  it('administrators and the system only, with read rights for others: nothing', () => {
    expect(writersIn('D:PAI(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)(A;OICI;0x1200a9;;;BU)(A;;FRFX;;;AU)')).toEqual([])
    expect(writersIn('D:')).toEqual([])
  })
  it('Domain Admins, Enterprise Admins and the built-in Administrator are administrators', () => {
    expect(writersIn('D:(A;OICI;FA;;;DA)(A;OICI;FA;;;EA)(A;OICI;FA;;;LA)(A;OICI;FA;;;S-1-5-21-111-222-333-512)(A;OICI;FA;;;S-1-5-21-111-222-333-519)(A;OICI;FA;;;S-1-5-21-111-222-333-500)')).toEqual([])
    expect(writersIn('D:(A;OICI;FA;;;S-1-5-21-111-222-333-1001)')).toEqual(['S-1-5-21-111-222-333-1001'])
    expect(writersIn('D:(A;OICI;FA;;;S-1-5-21-111-222-333-5120)')).toEqual(['S-1-5-21-111-222-333-5120'])
  })
  it('a user\'s own full control, a delete right, a change-the-access-list right, a conditional allow: weak; no access list at all: weak', () => {
    expect(writersIn('D:AI(A;OICIID;FA;;;S-1-5-21-1-2-3-1001)(A;OICI;FA;;;BA)')).toEqual(['S-1-5-21-1-2-3-1001'])
    expect(writersIn('D:(A;;SD;;;AU)')).toEqual(['AU'])
    expect(writersIn('D:(A;;WD;;;BU)')).toEqual(['BU'])
    expect(writersIn('D:(A;;GW;;;WD)')).toEqual(['WD'])
    expect(writersIn('D:NO_ACCESS_CONTROL')).toEqual(['everyone (no access list)'])
    expect(writersIn('D:PNO_ACCESS_CONTROL')).toEqual(['everyone (no access list)'])
  })
  it('a conditional entry is neither counted nor passed over: it is there, and the answer for that folder is "could not tell"', async () => {
    const sddl = 'D:AI(A;OICI;FA;;;BA)(XA;;FA;;;BU;(Member_of{SID(BU)}))'
    expect(hasConditionalEntry(sddl)).toBe(true)
    expect(hasConditionalEntry('D:AI(A;OICI;FA;;;BA)')).toBe(false)
    expect(writersIn(sddl)).toEqual([])
    const log: string[] = []
    const cond = Buffer.from(`Acira\r\n${sddl}\r\n`, 'utf16le')
    const base: MachineSeams = win({ tmpDir: () => os.tmpdir(), readFile: () => cond, runAsync: async () => '', log: (m) => log.push(m) })
    expect(await windowsWeakLocation('C:\\ProgramData\\Acira\\managed-policy.json', base)).toBeUndefined()
    expect(log.join('\n')).toMatch(/conditional entry/)
    // other entries that clearly let a user write still win
    const both = Buffer.from('Acira\r\nD:AI(A;;DCLCRPCR;;;BU)(XA;;FA;;;BU;(Member_of{SID(BU)}))\r\n', 'utf16le')
    expect(await windowsWeakLocation('C:\\ProgramData\\Acira\\managed-policy.json', { ...base, readFile: () => both })).toBe(true)
  })
  it('inherit-only entries do not apply to the object itself; a deny never makes it weaker', () => {
    expect(writersIn('D:(A;OICIIO;FA;;;BU)(D;;FA;;;BU)(A;OICI;FA;;;BA)')).toEqual([])
  })
})

describe('the saved list is read in the form Windows writes it', () => {
  const text = 'Acira\r\nD:PAI(A;OICI;FA;;;BA)(A;;DCLCRPCR;;;BU)\r\n'
  it('UTF-16 with a byte order mark, UTF-16 without one, UTF-8', () => {
    expect(decodeSaved(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]))).toBe(text)
    expect(decodeSaved(Buffer.from(text, 'utf16le'))).toBe(text)
    expect(decodeSaved(Buffer.from(text, 'utf8'))).toBe(text)
    expect(writersIn(decodeSaved(Buffer.from(text, 'utf16le')))).toEqual(['BU'])
  })
  it('a folder whose name starts with a non-Latin letter, no byte order mark: still UTF-16', () => {
    const cyr = '\u041a\u043e\u043c\u043f\u0430\u043d\u0438\u044f\r\nD:PAI(A;OICI;FA;;;BA)(A;;DCLCRPCR;;;BU)\r\n'
    const b = Buffer.from(cyr, 'utf16le')
    expect(b.subarray(0, 4).includes(0)).toBe(false)
    expect(decodeSaved(b)).toBe(cyr)
    expect(writersIn(decodeSaved(b))).toEqual(['BU'])
  })
  it('an entry with a rights word this program does not know is not passed over: "could not tell"', async () => {
    expect(hasUnreadableEntry('D:(A;;FA;;;BA)(A;;QQ;;;BU)')).toBe(true)
    expect(hasUnreadableEntry('D:(A;;FA;;;BA)(A;;DCLC;;;BU)')).toBe(false)
    expect(hasUnreadableEntry('D:(A;;QQ;;;BA)')).toBe(false)         // an administrator's entry is not judged
    expect(hasUnreadableEntry('D:(A;OICIIO;QQ;;;BU)')).toBe(false)   // inherit-only
    const log: string[] = []
    const odd = Buffer.from('Acira\r\nD:(A;;FA;;;BA)(A;;QQ;;;BU)\r\n', 'utf16le')
    expect(await windowsWeakLocation('C:\\ProgramData\\Acira\\managed-policy.json', win({ tmpDir: () => os.tmpdir(), readFile: () => odd, runAsync: async () => '', log: (m) => log.push(m) }))).toBeUndefined()
    expect(log.join('\n')).toMatch(/cannot read/)
  })
})

describe('the weak-place check (does not wait)', () => {
  const FILE = 'C:\\ProgramData\\Acira\\managed-policy.json'
  const sddlOf = (admin: boolean): Buffer => Buffer.from(`Acira\r\nD:PAI${admin ? '(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)' : '(A;OICI;FA;;;BA)(A;;DCLCRPCR;;;BU)'}\r\n`, 'utf16le')
  const seams = (opts: { admin?: boolean; fails?: boolean; log?: string[]; ran?: string[] } = {}): MachineSeams => win({
    tmpDir: () => os.tmpdir(),
    readFile: () => sddlOf(opts.admin ?? true),
    log: (m) => opts.log?.push(m),
    runAsync: async (file, args) => { opts.ran?.push(`${file} ${args[0]}`); if (opts.fails) throw new Error('denied'); return '' },
  })
  it('the rights check takes the system folder from the facts, and does not look for it again', async () => {
    const ran: string[] = []
    let looked = 0
    await windowsWeakLocation(FILE, { ...seams({ ran }), systemDir: 'D:\\Windows\\System32', realpath: () => { looked++; throw new Error('must not look') }, report: () => { looked++; return {} } })
    expect(ran[0]).toBe('D:\\Windows\\System32\\icacls.exe C:\\ProgramData\\Acira')
    expect(looked).toBe(0)
  })
  it('administrator-only rights: not weak; the programs are by full path', async () => {
    const ran: string[] = []
    expect(await windowsWeakLocation(FILE, seams({ ran }))).toBe(false)
    expect(ran).toEqual([`${SYS}\\icacls.exe C:\\ProgramData\\Acira`, `${SYS}\\icacls.exe ${FILE}`])
  })
  it('a user may write: weak, and the log names who', async () => {
    const log: string[] = []
    expect(await windowsWeakLocation(FILE, seams({ admin: false, log }))).toBe(true)
    expect(log.join('\n')).toMatch(/may be written by BU/)
  })
  it('a folder the person made gets full control for them in its own list: weak (the owner itself is not read)', async () => {
    const log: string[] = []
    const made = Buffer.from('Acira\r\nD:AI(A;OICIID;FA;;;S-1-5-21-1-2-3-1001)(A;OICIID;FA;;;BA)(A;OICIID;FA;;;SY)\r\n', 'utf16le')
    expect(await windowsWeakLocation(FILE, { ...seams({ log }), readFile: () => made })).toBe(true)
    expect(log.join('\n')).toMatch(/S-1-5-21-1-2-3-1001/)
  })
  it('a read that cannot be done says nothing but a log line (never a warning); the temp folder is removed', async () => {
    const log: string[] = [], before = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('acira-acl-')).length
    expect(await windowsWeakLocation(FILE, seams({ fails: true, log }))).toBeUndefined()
    expect(log.join('\n')).toMatch(/could not be read/)
    expect(await windowsWeakLocation(FILE, { platform: 'win32', report: () => ({}), exists: (f) => f === FILE, log: (m) => log.push(m) })).toBeUndefined()
    expect(await windowsWeakLocation(FILE, { ...seams(), platform: 'linux' })).toBeUndefined()
    expect(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('acira-acl-')).length).toBe(before)
  })
  it('no policy file (a folder alone, or nothing): nothing to protect, nothing run', async () => {
    const ran: string[] = []
    expect(await windowsWeakLocation(FILE, { ...seams({ ran }), exists: (f) => !f.endsWith('managed-policy.json') })).toBe(false)
    expect(ran).toEqual([])
  })
})

describe('the weak-place answer without waiting', () => {
  const make = (extra: { value?: () => Promise<boolean | undefined>; now?: () => number } = {}) => {
    const calls: string[] = [], updates: number[] = []
    let facts: { file: number[]; folder: number[] } | undefined = { file: [1, 1, 10], folder: [1, 1] }
    let clock = 1000
    const check = (file: string): Promise<boolean | undefined> => { calls.push(file); return (extra.value ?? (async () => true))() }
    const weak = createWeakCache({ check, stat: () => facts, now: extra.now ?? (() => clock), onUpdate: () => updates.push(1) })
    return { weak, calls, updates, set: (f: typeof facts) => { facts = f }, tick: (ms: number) => { clock += ms } }
  }
  const settle = () => new Promise((r) => setTimeout(r, 5))
  it('false until the answer is back, then true and the caller is told once; asked once for the same file', async () => {
    const w = make()
    expect(w.weak('f')).toBe(false)
    expect(w.weak('f')).toBe(false)
    expect(w.calls.length).toBe(1)
    await settle()
    expect(w.updates.length).toBe(1)
    expect(w.weak('f')).toBe(true)
    expect(w.calls.length).toBe(1)
  })
  it('a change of rights moves ctime: asked again; the same facts: not; five minutes: again anyway', async () => {
    const w = make()
    w.weak('f'); await settle()
    w.set({ file: [1, 2, 10], folder: [1, 1] }); w.weak('f'); await settle()
    expect(w.calls.length).toBe(2)
    w.set({ file: [1, 2, 10], folder: [5, 1] }); w.weak('f'); await settle()
    expect(w.calls.length).toBe(3)
    w.weak('f'); expect(w.calls.length).toBe(3)
    w.tick(301_000); w.weak('f'); await settle()
    expect(w.calls.length).toBe(4)
  })
  it('the administrator who follows the guide: weak first, clear after the rights change, and the caller is told', async () => {
    let answer = true
    const w = make({ value: async () => answer })
    w.weak('f'); await settle(); expect(w.weak('f')).toBe(true)
    answer = false; w.set({ file: [1, 3, 10], folder: [2, 1] }); w.weak('f'); await settle()
    expect(w.weak('f')).toBe(false)
    expect(w.updates.length).toBe(2)
  })
  it('"could not tell" keeps what was known and tells nobody; no file: false, nothing asked', async () => {
    const w = make({ value: async () => undefined })
    w.weak('f'); await settle()
    expect(w.weak('f')).toBe(false)
    expect(w.updates.length).toBe(0)
    w.set(undefined)
    expect(w.weak('f')).toBe(false)
    expect(w.calls.length).toBe(1)
  })
})

describe('managed-entry wiring (source)', () => {
  const src = (f: string): string => fs.readFileSync(path.join(__dirname, f), 'utf8')
  it('nothing waits for a program in front of the first window, nothing reads the environment, and the shell starts the questions early', () => {
    const entry = src('../../src/enterprise/managed-entry.ts')
    expect(entry).not.toMatch(/execFileSync|execSync|spawnSync/)
    expect(entry).not.toMatch(/have\.dispose\(\)/)   // the running agent keeps ONE service object: it moves, it is never swapped
    expect(entry.match(/have\.moveTo\(locations, memoryOf\(locations\.file\)\)/g)?.length).toBe(2)   // sharedManaged and peek
    expect(entry).toMatch(/onComplete: \(\) =>/)
    expect(entry).toMatch(/svc\.refresh = \(\) => \{ if \(process\.platform === 'win32'\) \{ try \{ machine\.settle\(\)/)   // a task's start settles the answer first
    expect(entry).toMatch(/createMachineFacts\(/)
    expect(entry).toMatch(/export const warmManagedLocations = \(\): void => machine\.warm\(\)/)
    expect(entry).toMatch(/onUpdate: \(\) => \{ try \{ \(globalThis as Holder\)\[KEY\]\?\.refresh\(\)/)
    expect(entry).toMatch(/weakLocation: windowsWeak/)
    expect(entry).toMatch(/!\(process\.env\.ACIRA_BROWSER_TEST_DATA && process\.env\.ACIRA_MANAGED_POLICY_DIR\)/)
    expect(src('../../src/enterprise/managed-policy.ts')).not.toMatch(/env\.ProgramData/)
    expect(fs.readFileSync(path.join(__dirname, '../../../../desktop/agent/agent-switch.cjs'), 'utf8')).toMatch(/warmManagedLocations/)
  })
})
